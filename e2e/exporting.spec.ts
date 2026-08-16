/**
 * Export verticals: custom resolution with contain bars, in/out range, PNG
 * sequence honouring resolution/range, and cancellation cleanup.
 */

import { expect, test } from '@playwright/test'
import { inspectMediaFile, makeFrameFiles, openEditor } from './helpers'

test.describe.configure({ mode: 'serial' })

async function seedProject(page: import('@playwright/test').Page, frames = 12) {
  await page.getByRole('button', { name: 'Nuevo proyecto' }).click()
  const files = await makeFrameFiles(page, frames)
  await page.locator('input[type="file"][accept="image/*"]').first().setInputFiles(files)
  await expect(page.getByText(`Secuencia (${frames} frames)`)).toBeVisible({ timeout: 20_000 })
  await page.getByTitle(new RegExp(`^Secuencia \\(${frames} frames\\) — doble clic`)).dblclick()
}

test('resolución personalizada + contain: el archivo sale con barras, no estirado', async ({
  page,
}) => {
  test.slow()
  await openEditor(page)
  await seedProject(page)

  await page.getByRole('button', { name: 'Exportar', exact: true }).click()
  await expect(page.getByText(/WebCodecs|MediaRecorder/)).toBeVisible({ timeout: 20_000 })

  // Vertical 9:16 con contain (por defecto): un proyecto 16:9 debe conservar su
  // aspecto y rellenar con fondo, no estirarse (la conducta antigua distorsionaba).
  await page.getByRole('button', { name: /^9:16/ }).click()

  const downloadPromise = page.waitForEvent('download', { timeout: 120_000 })
  await page.getByRole('button', { name: 'Exportar vídeo' }).click()
  const download = await downloadPromise
  const filename = download.suggestedFilename()

  const { readFileSync } = await import('node:fs')
  const bytes = readFileSync((await download.path())!)
  const report = await inspectMediaFile(
    page,
    bytes,
    filename.endsWith('.mp4') ? 'video/mp4' : 'video/webm',
    [0.4],
  )
  expect(report.width).toBe(1080)
  expect(report.height).toBe(1920)
  // El contenido verde vive en la banda central; arriba y abajo hay fondo negro,
  // así que el porcentaje de verde debe ser claramente menor que en un stretch
  // (16:9 en 9:16 con contain ocupa ~32% del alto).
  expect(report.frames[0].green).toBeGreaterThan(5)
  expect(report.frames[0].green).toBeLessThan(45)
})

test('exportar sólo el rango in→out produce la duración del rango', async ({ page }) => {
  test.slow()
  await openEditor(page)
  await seedProject(page, 24) // 2 s a 12 fps

  // Marcar in en 0.5 s y out en 1.5 s.
  await page.keyboard.press('Home')
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight')
  await page.keyboard.press('i')
  for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowRight')
  await page.keyboard.press('o')

  await page.getByRole('button', { name: 'Exportar', exact: true }).click()
  await expect(page.getByText(/WebCodecs|MediaRecorder/)).toBeVisible({ timeout: 20_000 })
  await page.getByRole('button', { name: /^720p/ }).click()
  await page.getByRole('button', { name: /In→Out/ }).click()

  const downloadPromise = page.waitForEvent('download', { timeout: 120_000 })
  await page.getByRole('button', { name: 'Exportar vídeo' }).click()
  const download = await downloadPromise

  const { readFileSync } = await import('node:fs')
  const bytes = readFileSync((await download.path())!)
  const report = await inspectMediaFile(
    page,
    bytes,
    download.suggestedFilename().endsWith('.mp4') ? 'video/mp4' : 'video/webm',
    [0.2],
  )
  // 1 s de rango, no los 2 s del proyecto.
  expect(report.duration).toBeGreaterThan(0.7)
  expect(report.duration).toBeLessThan(1.4)
})

test('la secuencia PNG respeta resolución y rango elegidos', async ({ page }) => {
  test.slow()
  await openEditor(page)
  await seedProject(page, 12) // 1 s

  // Rango 0.25→0.75 (6 frames de 12).
  await page.keyboard.press('Home')
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight')
  await page.keyboard.press('i')
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight')
  await page.keyboard.press('o')

  await page.getByRole('button', { name: 'Exportar', exact: true }).click()
  await expect(page.getByText(/WebCodecs|MediaRecorder/)).toBeVisible({ timeout: 20_000 })
  await page.getByRole('button', { name: /^720p/ }).click()
  await page.getByRole('button', { name: /In→Out/ }).click()

  const downloadPromise = page.waitForEvent('download', { timeout: 120_000 })
  await page.getByTitle('Todos los frames como PNG numerados en un zip').click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toMatch(/frames\.zip$/)

  const { readFileSync } = await import('node:fs')
  const bytes = readFileSync((await download.path())!)
  // Un zip real y no vacío; el conteo exacto se valida contando cabeceras PK\x03\x04.
  expect(bytes.subarray(0, 2).toString('ascii')).toBe('PK')
  let entries = 0
  for (let i = 0; i < bytes.length - 4; i++) {
    if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x03 && bytes[i + 3] === 0x04) {
      entries++
    }
  }
  // 0.5 s a 12 fps = 6 frames.
  expect(entries).toBe(6)
})

test('cancelar una exportación libera el pipeline y permite reexportar', async ({ page }) => {
  test.slow()
  await openEditor(page)
  await seedProject(page, 48) // 4 s: da tiempo a cancelar

  await page.getByRole('button', { name: 'Exportar', exact: true }).click()
  await expect(page.getByText(/WebCodecs|MediaRecorder/)).toBeVisible({ timeout: 20_000 })
  await page.getByRole('button', { name: /^4K/ }).click()

  await page.getByRole('button', { name: 'Exportar vídeo' }).click()
  // Cancelar en cuanto la barra de progreso exista.
  await expect(page.getByRole('button', { name: 'Cancelar' })).toBeVisible({ timeout: 20_000 })
  await page.getByRole('button', { name: 'Cancelar' }).click()

  // El modal vuelve al estado de ajustes sin colgarse…
  await expect(page.getByRole('button', { name: 'Exportar vídeo' })).toBeVisible({ timeout: 20_000 })

  // …y una exportación corta posterior funciona de principio a fin.
  await page.getByRole('button', { name: /^720p/ }).click()
  const downloadPromise = page.waitForEvent('download', { timeout: 120_000 })
  await page.getByRole('button', { name: 'Exportar vídeo' }).click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toMatch(/\.(mp4|webm)$/)
})
