/**
 * Video verticals: real imported footage, real chroma key, real export.
 *
 * Every fixture is recorded by the browser under test (green backdrop, red square
 * travelling left to right), so nothing binary or copyrighted lives in the repo.
 */

import { expect, test } from '@playwright/test'
import {
  greenRatio,
  inspectMediaFile,
  makeGreenScreenVideo,
  openEditor,
  redCentroid,
  trackErrors,
} from './helpers'

test.describe.configure({ mode: 'serial' })

/** The media-bin card for the imported fixture (the toast also says "croma"). */
const ASSET_CARD = /^croma — doble clic/

/** Imports a procedurally recorded green-screen clip into a clean project. */
async function importGreenVideo(
  page: import('@playwright/test').Page,
  options: { seconds?: number; audio?: boolean } = {},
) {
  await page.getByRole('button', { name: 'Nuevo proyecto' }).click()
  const video = await makeGreenScreenVideo(page, {
    seconds: options.seconds ?? 2,
    audio: options.audio,
  })
  await page.locator('input[type="file"][accept="video/*"]').first().setInputFiles({
    name: video.name,
    mimeType: video.mimeType,
    buffer: video.buffer,
  })
  await expect(page.getByTitle(ASSET_CARD)).toBeVisible({ timeout: 30_000 })
  return video
}

/** Adds the imported clip to the timeline and waits for the store to agree. */
async function addToTimeline(page: import('@playwright/test').Page) {
  await page.getByTitle(ASSET_CARD).dblclick()
  await expect
    .poll(() => page.evaluate(() => window.__stmprStore.getState().project.clips.length), {
      timeout: 10_000,
    })
    .toBeGreaterThan(0)
}

test('el chroma key elimina el verde de un VÍDEO importado y el matte avanza por frame', async ({
  page,
}) => {
  test.slow()
  const errors = trackErrors(page)
  await openEditor(page)
  await importGreenVideo(page)

  // Al timeline (doble clic añade y selecciona el clip).
  await addToTimeline(page)
  await page.keyboard.press('Home')
  // Entrar en el clip: 6 frames a 12 fps = 0.5 s.
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight')

  // 1. Sin croma el fondo verde domina el encuadre. Se sondea en vez de dormir:
  //    el decodificador por asset entrega el primer frame de forma asíncrona.
  await expect.poll(() => greenRatio(page), { timeout: 20_000 }).toBeGreaterThan(20)
  const raw = await greenRatio(page)

  // 2. Activar el croma sobre el clip de vídeo.
  await page.getByRole('button', { name: 'Fondo', exact: true }).click()
  await page.getByRole('switch').first().click()

  // Con el bug de `frame.width` esto se quedaba en el mismo valor que `raw`.
  await expect.poll(() => greenRatio(page), { timeout: 20_000 }).toBeLessThan(3)
  const keyed = await greenRatio(page)
  expect(keyed).toBeLessThan(raw / 5)

  // 3. El matte NO se congela en el primer frame: el objeto rojo se desplaza y el
  //    fondo sigue eliminado en cada posición.
  const positions: number[] = []
  const greens: number[] = []
  for (let step = 0; step < 4; step++) {
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight')
    // Esperar a que el frame nuevo esté decodificado y keyed antes de medir.
    await expect
      .poll(() => redCentroid(page).then((r) => r.ratio), { timeout: 15_000 })
      .toBeGreaterThan(0.2)
    const { x } = await redCentroid(page)
    if (x !== null) positions.push(x)
    greens.push(await greenRatio(page))
  }

  expect(positions.length).toBeGreaterThanOrEqual(3)
  // Movimiento real de izquierda a derecha entre el primer y el último muestreo.
  expect(positions[positions.length - 1]).toBeGreaterThan(positions[0] + 0.05)
  // Y el fondo continúa keyed en todos ellos.
  for (const g of greens) expect(g).toBeLessThan(3)

  expect(errors).toEqual([])
})

test('exportar un vídeo con croma produce un archivo real, verificado al reabrirlo', async ({
  page,
}) => {
  test.slow()
  await openEditor(page)
  await importGreenVideo(page)

  await addToTimeline(page)
  await page.getByRole('button', { name: 'Fondo', exact: true }).click()
  await page.getByRole('switch').first().click()
  await page.waitForTimeout(500)

  await page.getByRole('button', { name: 'Exportar', exact: true }).click()
  await expect(page.getByText(/WebCodecs|MediaRecorder/)).toBeVisible({ timeout: 20_000 })
  await page.getByRole('button', { name: /^720p/ }).click()

  const downloadPromise = page.waitForEvent('download', { timeout: 120_000 })
  await page.getByRole('button', { name: 'Exportar vídeo' }).click()
  const download = await downloadPromise
  const filename = download.suggestedFilename()
  expect(filename).toMatch(/\.(mp4|webm)$/)

  const path = await download.path()
  const { readFileSync } = await import('node:fs')
  const bytes = readFileSync(path!)

  // Reabrir de verdad: duración, dimensiones y frames representativos.
  const report = await inspectMediaFile(
    page,
    bytes,
    filename.endsWith('.mp4') ? 'video/mp4' : 'video/webm',
    [0.2, 0.9, 1.6],
  )

  expect(report.width).toBe(1280)
  expect(report.height).toBe(720)
  expect(report.duration).toBeGreaterThan(1.2)
  expect(report.duration).toBeLessThan(3.5)

  for (const frame of report.frames) {
    // El croma viajó al archivo: nada de fondo verde en el exportado.
    expect(frame.green).toBeLessThan(4)
    // Y el sujeto sí está presente.
    expect(frame.red).toBeGreaterThan(0.15)
  }

  const xs = report.frames.map((f) => f.redX).filter((x): x is number => x !== null)
  expect(xs.length).toBe(report.frames.length)
  // El archivo contiene movimiento, no el mismo frame repetido.
  expect(xs[xs.length - 1]).toBeGreaterThan(xs[0] + 0.05)
})

test('el audio embebido de un vídeo se detecta, se mezcla y se puede desactivar', async ({
  page,
}) => {
  test.slow()
  await openEditor(page)
  await importGreenVideo(page, { seconds: 2, audio: true })

  // 1. La importación detecta la pista de audio del contenedor.
  const asset = await page.evaluate(() => {
    const a = window.__stmprStore.getState().project.assets.find((x) => x.kind === 'video')
    return a ? { hasEmbeddedAudio: a.hasEmbeddedAudio, duration: a.duration } : null
  })
  expect(asset?.hasEmbeddedAudio).toBe(true)

  await addToTimeline(page)

  // 2. Exportar CON audio → el archivo trae pista de audio decodificable.
  await page.getByRole('button', { name: 'Exportar', exact: true }).click()
  await expect(page.getByText(/WebCodecs|MediaRecorder/)).toBeVisible({ timeout: 20_000 })
  await page.getByRole('button', { name: /^720p/ }).click()

  let downloadPromise = page.waitForEvent('download', { timeout: 120_000 })
  await page.getByRole('button', { name: 'Exportar vídeo' }).click()
  let download = await downloadPromise
  let filename = download.suggestedFilename()
  const { readFileSync } = await import('node:fs')
  let bytes = readFileSync((await download.path())!)

  const withAudio = await inspectMediaFile(
    page,
    bytes,
    filename.endsWith('.mp4') ? 'video/mp4' : 'video/webm',
    [0.5],
  )
  expect(withAudio.hasAudio).toBe(true)

  // 3. Exportar SIN audio → el mismo proyecto entrega un archivo mudo.
  // (El modal tiene un aspa con aria-label "Cerrar" y el botón de texto; queremos el segundo.)
  await page.getByRole('button', { name: 'Cerrar', exact: true }).filter({ hasText: 'Cerrar' }).click()
  await page.getByRole('button', { name: 'Exportar', exact: true }).click()
  await expect(page.getByText(/WebCodecs|MediaRecorder/)).toBeVisible({ timeout: 20_000 })
  await page.getByRole('button', { name: /^720p/ }).click()
  await page.getByRole('button', { name: 'Sin audio' }).click()

  downloadPromise = page.waitForEvent('download', { timeout: 120_000 })
  await page.getByRole('button', { name: 'Exportar vídeo' }).click()
  download = await downloadPromise
  filename = download.suggestedFilename()
  bytes = readFileSync((await download.path())!)

  const silent = await inspectMediaFile(
    page,
    bytes,
    filename.endsWith('.mp4') ? 'video/mp4' : 'video/webm',
    [0.5],
  )
  expect(silent.hasAudio).toBe(false)
  // Y sigue siendo un vídeo válido, no un archivo roto.
  expect(silent.width).toBe(1280)
  expect(silent.duration).toBeGreaterThan(1.2)
})

test('dos clips del mismo vídeo con offsets distintos muestran frames distintos a la vez', async ({
  page,
}) => {
  test.slow()
  await openEditor(page)
  await importGreenVideo(page, { seconds: 3 })

  // Dos clips del mismo asset: uno desde el principio, otro desplazado en la fuente.
  const layout = await page.evaluate(() => {
    const store = window.__stmprStore
    const state = store.getState()
    const asset = state.project.assets.find((a) => a.kind === 'video')
    if (!asset) return null

    const base = {
      kind: 'video' as const,
      assetId: asset.id,
      speed: 1,
      duration: 1,
      transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 },
    }
    state.addClips([
      // Izquierda del encuadre: primeros instantes de la fuente.
      {
        ...base,
        id: 'clip_head',
        trackId: 'v1',
        name: 'cabeza',
        start: 0,
        sourceStartSec: 0,
        transform: { x: -320, y: 0, scale: 0.45, rotation: 0, opacity: 1 },
      },
      // Derecha del encuadre: el final de la misma fuente, al mismo tiempo.
      {
        ...base,
        id: 'clip_tail',
        trackId: 'v2',
        name: 'cola',
        start: 0,
        sourceStartSec: 2,
        transform: { x: 320, y: 0, scale: 0.45, rotation: 0, opacity: 1 },
      },
    ])
    return { assetId: asset.id }
  })
  expect(layout).not.toBeNull()

  await page.keyboard.press('Home')
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight')
  // El decodificador por asset necesita un momento para servir ambos timestamps.
  await page.waitForTimeout(2500)

  // Cada mitad del encuadre muestra su propio instante de la fuente: el cuadrado
  // rojo está a distinta altura horizontal dentro de cada miniatura.
  const halves = await page.evaluate(() => {
    const canvas = document.querySelector('main canvas') as HTMLCanvasElement | null
    if (!canvas) return null
    const ctx = canvas.getContext('2d')!
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
    const acc = [
      { sum: 0, n: 0 },
      { sum: 0, n: 0 },
    ]
    for (let y = 0; y < canvas.height; y += 2) {
      for (let x = 0; x < canvas.width; x += 2) {
        const i = (y * canvas.width + x) * 4
        if (data[i] > 90 && data[i] > data[i + 1] * 1.7 && data[i] > data[i + 2] * 1.7) {
          const half = x < canvas.width / 2 ? 0 : 1
          acc[half].sum += x
          acc[half].n++
        }
      }
    }
    return acc.map((a, idx) =>
      a.n > 0
        ? // posición relativa dentro de su mitad, 0..1
          (a.sum / a.n - (idx === 0 ? 0 : canvas.width / 2)) / (canvas.width / 2)
        : null,
    )
  })

  expect(halves).not.toBeNull()
  const [head, tail] = halves as (number | null)[]
  expect(head).not.toBeNull()
  expect(tail).not.toBeNull()
  // La fuente mueve el cuadrado de izquierda a derecha con el tiempo: el clip que
  // arranca en 2 s debe mostrarlo más a la derecha que el que arranca en 0 s.
  expect(tail as number).toBeGreaterThan((head as number) + 0.1)
})
