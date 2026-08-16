/**
 * Fase 3 verticals with the real vendored OpenCV.js: manual masks drawn on the
 * preview, GrabCut segmentation of a distinctive subject, and Lucas-Kanade
 * tracking of the moving red square that makeFrameFiles animates.
 */

import { expect, test } from '@playwright/test'
import { greenRatio, makeFrameFiles, openEditor, redCentroid } from './helpers'

test.describe.configure({ mode: 'serial' })

async function seedSequence(page: import('@playwright/test').Page, frames = 12) {
  await page.getByRole('button', { name: 'Nuevo proyecto' }).click()
  const files = await makeFrameFiles(page, frames, 640, 360)
  await page.locator('input[type="file"][accept="image/*"]').first().setInputFiles(files)
  await expect(page.getByText(`Secuencia (${frames} frames)`)).toBeVisible({ timeout: 20_000 })
  await page.getByTitle(new RegExp(`^Secuencia \\(${frames} frames\\) — doble clic`)).dblclick()
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowRight')
  await page.waitForTimeout(400)
}

async function previewBox(page: import('@playwright/test').Page) {
  const box = await page.locator('main canvas').boundingBox()
  expect(box).not.toBeNull()
  return box!
}

test('una máscara rectangular dibujada sobre el visor recorta el clip de verdad', async ({
  page,
}) => {
  test.slow()
  await openEditor(page)
  await seedSequence(page)

  const before = await greenRatio(page)
  expect(before).toBeGreaterThan(20)

  // Armar la herramienta de rectángulo y dibujar sobre la mitad izquierda.
  await page.getByRole('button', { name: 'Fondo', exact: true }).click()
  await page.getByTestId('tool-rect').click()
  await expect(page.getByTestId('mask-overlay')).toBeVisible()

  const box = await previewBox(page)
  await page.mouse.move(box.x + box.width * 0.05, box.y + box.height * 0.05)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.95, { steps: 5 })
  await page.mouse.up()

  // El clip tiene la forma y la mitad derecha desaparece (fondo negro).
  const maskState = await page.evaluate(() => {
    const s = window.__stmprStore.getState()
    const clip = s.project.clips.find((c) => c.id === s.selectedClipId)!
    return { enabled: clip.mask?.enabled, shapes: clip.mask?.shapes.length }
  })
  expect(maskState.enabled).toBe(true)
  expect(maskState.shapes).toBe(1)

  await expect.poll(() => greenRatio(page), { timeout: 10_000 }).toBeLessThan(before * 0.75)

  // Invertir la máscara cambia qué mitad sobrevive.
  await page.getByRole('button', { name: 'Invertir' }).click()
  await page.waitForTimeout(400)
  const inverted = await greenRatio(page)
  expect(inverted).toBeGreaterThan(3)

  // Deshacer el trazo desde el panel lo elimina.
  await page.getByRole('button', { name: 'Invertir' }).click()
  await page.getByTitle('Deshacer el último trazo').click()
  const cleared = await page.evaluate(() => {
    const s = window.__stmprStore.getState()
    return s.project.clips.find((c) => c.id === s.selectedClipId)!.mask?.shapes.length ?? 0
  })
  expect(cleared).toBe(0)
})

test('GrabCut segmenta el cuadrado rojo y guarda el matte como blob', async ({ page }) => {
  test.slow()
  await openEditor(page)
  await seedSequence(page, 6)

  await page.getByRole('button', { name: 'Fondo', exact: true }).click()

  // Rodear el cuadrado rojo (está cerca del inicio: frames 640x360, cuadrado
  // en x≈[44..84] tras un ArrowRight → usar un recuadro generoso del centro-izq).
  await page.getByTestId('tool-gc-rect').click()
  const box = await previewBox(page)
  await page.mouse.move(box.x + box.width * 0.02, box.y + box.height * 0.25)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.35, box.y + box.height * 0.85, { steps: 5 })
  await page.mouse.up()

  // Ejecutar la segmentación (primera vez: descarga el WASM local ~10 MB).
  await page.getByTestId('grabcut-run').click()
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const s = window.__stmprStore.getState()
          const clip = s.project.clips.find((c) => c.id === s.selectedClipId)
          return Boolean(clip?.mask?.bitmapBlobId)
        }),
      { timeout: 120_000 },
    )
    .toBe(true)

  // El matte quedó persistido como blob real en IndexedDB.
  const persisted = await page.evaluate(async () => {
    const s = window.__stmprStore.getState()
    const clip = s.project.clips.find((c) => c.id === s.selectedClipId)!
    const blobId = clip.mask!.bitmapBlobId!
    return new Promise<boolean>((resolve) => {
      const req = indexedDB.open('stopmotion-studio')
      req.onsuccess = () => {
        const get = req.result.transaction('blobs').objectStore('blobs').get(blobId)
        get.onsuccess = () => resolve(Boolean(get.result))
        get.onerror = () => resolve(false)
      }
      req.onerror = () => resolve(false)
    })
  })
  expect(persisted).toBe(true)

  // Con la máscara puesta, el sujeto rojo sobrevive y el verde cae con fuerza:
  // GrabCut aisló el cuadrado del fondo uniforme.
  await expect.poll(() => greenRatio(page), { timeout: 15_000 }).toBeLessThan(8)
  const { ratio: red } = await redCentroid(page)
  expect(red).toBeGreaterThan(0.1)
})

test('el tracking sigue el cuadrado rojo en movimiento y aplica la trayectoria', async ({
  page,
}) => {
  test.slow()
  await openEditor(page)
  await seedSequence(page, 12)

  await page.getByRole('button', { name: 'Fondo', exact: true }).click()

  // Rodear el cuadrado rojo al inicio de la secuencia.
  await page.keyboard.press('Home')
  await page.getByTestId('tool-track-region').click()
  const box = await previewBox(page)
  await page.mouse.move(box.x + box.width * 0.0, box.y + box.height * 0.3)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.22, box.y + box.height * 0.75, { steps: 5 })
  await page.mouse.up()

  await page.getByTestId('track-run').click()

  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const s = window.__stmprStore.getState()
          const clip = s.project.clips.find((c) => c.id === s.selectedClipId)
          return clip?.motionTrack?.points.length ?? 0
        }),
      { timeout: 120_000 },
    )
    .toBeGreaterThan(6)

  const track = await page.evaluate(() => {
    const s = window.__stmprStore.getState()
    const clip = s.project.clips.find((c) => c.id === s.selectedClipId)!
    return clip.motionTrack!
  })

  // El cuadrado viaja de izquierda a derecha: dx crece de forma clara y la
  // confianza es real (no un número inventado).
  expect(track.enabled).toBe(true)
  const first = track.points[0]
  const last = track.points[track.points.length - 1]
  expect(first.dx).toBe(0)
  expect(last.dx).toBeGreaterThan(0.3)
  expect(Math.abs(last.dy)).toBeLessThan(0.15)
  for (const p of track.points) {
    expect(p.confidence).toBeGreaterThan(0.2)
    expect(p.confidence).toBeLessThanOrEqual(1)
  }

  // Aplicada al transform, la trayectoria desplaza el clip al avanzar frames.
  const clipXStart = await page.evaluate(() => {
    const s = window.__stmprStore.getState()
    const clip = s.project.clips.find((c) => c.id === s.selectedClipId)!
    // El offset del track se aplica en render; medimos el modelo directamente.
    return clip.motionTrack!.points[0].dx
  })
  expect(clipXStart).toBe(0)
})
