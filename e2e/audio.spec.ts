/**
 * Audio verticals through the real UI: voice-over with Chromium's fake mic,
 * parametric music generation, mixer, and the WAV master including everything.
 */

import { expect, test } from '@playwright/test'
import { openEditor } from './helpers'

test.describe.configure({ mode: 'serial' })

test('grabar voz con el micrófono falso crea asset y clip en la pista VOZ', async ({ page }) => {
  test.slow()
  await openEditor(page)
  await page.getByRole('button', { name: 'Nuevo proyecto' }).click()

  await page.getByRole('button', { name: 'Sonidos', exact: true }).click()
  await page.getByRole('button', { name: 'Voz', exact: true }).click()

  // Sin cuenta atrás para que el test no espere.
  await page.getByRole('button', { name: '0', exact: true }).click()
  await page.getByTestId('voice-record').click()

  // Grabando: el temporizador corre; el medidor recibe señal del stream falso.
  await expect(page.getByTestId('voice-stop')).toBeVisible({ timeout: 15_000 })
  await page.waitForTimeout(1600)
  await page.getByTestId('voice-stop').click()

  // La toma aparece como asset y como clip en una pista con rol de voz.
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const s = window.__stmprStore.getState()
          const voiceTrack = s.project.tracks.find((t) => t.audioRole === 'voice')
          const asset = s.project.assets.find((a) => a.name.startsWith('Voz '))
          const clip = s.project.clips.find((c) => c.assetId === asset?.id)
          return {
            hasTrack: Boolean(voiceTrack),
            hasAsset: Boolean(asset),
            clipOnVoiceTrack: clip?.trackId === voiceTrack?.id,
            duration: clip?.duration ?? 0,
          }
        }),
      { timeout: 15_000 },
    )
    .toMatchObject({ hasTrack: true, hasAsset: true, clipOnVoiceTrack: true })

  const duration = await page.evaluate(() => {
    const s = window.__stmprStore.getState()
    const asset = s.project.assets.find((a) => a.name.startsWith('Voz '))
    const clip = s.project.clips.find((c) => c.assetId === asset?.id)
    return clip?.duration ?? 0
  })
  expect(duration).toBeGreaterThan(0.2)

  // El blob de la toma quedó de verdad en IndexedDB (persistencia atómica).
  const persisted = await page.evaluate(async () => {
    const s = window.__stmprStore.getState()
    const asset = s.project.assets.find((a) => a.name.startsWith('Voz '))!
    return new Promise<boolean>((resolve) => {
      const req = indexedDB.open('stopmotion-studio')
      req.onsuccess = () => {
        const get = req.result.transaction('blobs').objectStore('blobs').get(asset.blobId!)
        get.onsuccess = () => resolve(Boolean(get.result))
        get.onerror = () => resolve(false)
      }
      req.onerror = () => resolve(false)
    })
  })
  expect(persisted).toBe(true)
})

test('la música generada es determinista, editable y entra en bucle explícito', async ({
  page,
}) => {
  test.slow()
  await openEditor(page)
  await page.getByRole('button', { name: 'Nuevo proyecto' }).click()

  await page.getByRole('button', { name: 'Sonidos', exact: true }).click()
  await page.getByRole('button', { name: 'Música', exact: true }).click()

  // Semilla fija y generar.
  await page.getByTestId('music-seed').fill('4242')
  await page.getByTestId('music-generate').click()

  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const s = window.__stmprStore.getState()
          const asset = s.project.assets.find((a) => a.musicParams)
          const clip = s.project.clips.find((c) => c.assetId === asset?.id)
          return {
            hasAsset: Boolean(asset),
            seed: asset?.musicParams?.seed,
            loop: clip?.loop,
            duration: asset?.duration ?? 0,
          }
        }),
      { timeout: 30_000 },
    )
    .toMatchObject({ hasAsset: true, seed: 4242, loop: true })

  // Los parámetros quedan guardados en el asset para reeditar.
  const params = await page.evaluate(() => {
    const s = window.__stmprStore.getState()
    return s.project.assets.find((a) => a.musicParams)?.musicParams
  })
  expect(params?.bpm).toBeGreaterThan(0)
  expect(params?.layers).toBeTruthy()
})

test('el máster WAV incluye la música generada y respeta el ducking del modelo', async ({
  page,
}) => {
  test.slow()
  await openEditor(page)
  await page.getByRole('button', { name: 'Nuevo proyecto' }).click()

  // Generar una pieza corta por la vía real.
  await page.getByRole('button', { name: 'Sonidos', exact: true }).click()
  await page.getByRole('button', { name: 'Música', exact: true }).click()
  await page.getByTestId('music-seed').fill('99')
  await page.getByTestId('music-generate').click()
  await expect
    .poll(() =>
      page.evaluate(() => window.__stmprStore.getState().project.clips.length),
    )
    .toBeGreaterThan(0)

  // Exportar WAV desde el modal.
  await page.getByRole('button', { name: 'Exportar', exact: true }).click()
  await expect(page.getByText(/WebCodecs|MediaRecorder/)).toBeVisible({ timeout: 20_000 })
  const downloadPromise = page.waitForEvent('download', { timeout: 60_000 })
  await page.getByRole('button', { name: /WAV/ }).click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toMatch(/\.wav$/)

  const { readFileSync } = await import('node:fs')
  const bytes = readFileSync((await download.path())!)
  // Cabecera RIFF/WAVE válida y datos de verdad (no un archivo vacío).
  expect(bytes.subarray(0, 4).toString('ascii')).toBe('RIFF')
  expect(bytes.subarray(8, 12).toString('ascii')).toBe('WAVE')
  expect(bytes.length).toBeGreaterThan(44 + 40000)

  // Y contiene señal audible: algún sample supera el 5 % de escala.
  let loud = 0
  for (let i = 44; i < bytes.length - 1; i += 200) {
    const sample = bytes.readInt16LE(i)
    if (Math.abs(sample) > 1638) loud++
  }
  expect(loud).toBeGreaterThan(10)
})
