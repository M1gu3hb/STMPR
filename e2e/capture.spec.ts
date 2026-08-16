/**
 * Advanced capture verticals with Chromium's fake camera: aids (histogram,
 * zebras, peaking, safe areas), effective resolution, review/redo of the last
 * capture, and the intervalometer's overlap guard.
 */

import { expect, test } from '@playwright/test'
import { openEditor } from './helpers'

test.describe.configure({ mode: 'serial' })

async function openCapture(page: import('@playwright/test').Page) {
  await page.getByRole('button', { name: 'Cámara', exact: true }).click()
  await page.getByRole('button', { name: /Abrir estudio de captura/ }).click()
  await expect(page.getByText('0 frames capturados')).toBeVisible({ timeout: 15_000 })
  await page.waitForTimeout(900)
}

test('histograma, zebras, peaking y áreas seguras se activan sin errores', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await openEditor(page)
  await page.getByRole('button', { name: 'Nuevo proyecto' }).click()
  await openCapture(page)

  // La resolución efectiva de la cámara falsa se muestra.
  await expect(page.getByText(/→ \d+×\d+/)).toBeVisible({ timeout: 10_000 })

  await page.getByTestId('toggle-histogram').click()
  await expect(page.getByTestId('histogram-canvas')).toBeVisible()
  // El histograma pinta contenido real (no queda en negro puro).
  await page.waitForTimeout(600)
  const histLit = await page.evaluate(() => {
    const canvas = document.querySelector(
      '[data-testid="histogram-canvas"]',
    ) as HTMLCanvasElement | null
    if (!canvas) return -1
    const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height)
    let lit = 0
    for (let i = 0; i < data.length; i += 4 * 13) if (data[i + 3] > 0 && (data[i] > 30 || data[i + 1] > 30 || data[i + 2] > 30)) lit++
    return lit
  })
  expect(histLit).toBeGreaterThan(5)

  await page.getByTestId('toggle-zebras').click()
  await page.getByTestId('toggle-peaking').click()
  // Ciclar áreas seguras: off → 16:9 → 9:16 → 1:1.
  await page.getByTestId('toggle-safearea').click()
  await expect(page.getByTestId('toggle-safearea')).toContainText('16:9')
  await page.getByTestId('toggle-safearea').click()
  await expect(page.getByTestId('toggle-safearea')).toContainText('9:16')
  await page.getByTestId('toggle-safearea').click()
  await expect(page.getByTestId('toggle-safearea')).toContainText('1:1')

  await page.waitForTimeout(700)
  expect(errors).toEqual([])
})

test('la revisión de la última captura permite rehacerla sin dejar frames colgados', async ({
  page,
}) => {
  await openEditor(page)
  await page.getByRole('button', { name: 'Nuevo proyecto' }).click()
  await openCapture(page)

  await page.getByTitle('Capturar frame (Espacio)').click()
  await expect(page.getByText('1 frames capturados')).toBeVisible({ timeout: 10_000 })
  await page.getByTitle('Capturar frame (Espacio)').click()
  await expect(page.getByText('2 frames capturados')).toBeVisible({ timeout: 10_000 })

  // La miniatura de revisión aparece; "Rehacer" quita la última foto.
  await expect(page.getByAltText('Última captura')).toBeVisible()
  await page.getByTitle('Eliminar esta captura y repetirla').click()
  await expect(page.getByText('1 frames capturados')).toBeVisible()

  const frames = await page.evaluate(() => {
    const s = window.__stmprStore.getState()
    const asset = s.project.assets.find((a) => a.frames)
    return asset?.frames?.length ?? -1
  })
  expect(frames).toBe(1)
})

test('el intervalómetro no solapa capturas aunque el tick llegue durante una', async ({ page }) => {
  test.slow()
  await openEditor(page)
  await page.getByRole('button', { name: 'Nuevo proyecto' }).click()
  await openCapture(page)

  // Intervalo de 2 s durante ~7 s → como máximo 3-4 capturas, nunca una tormenta.
  await page.getByLabel(/Intervalo/).selectOption('2')
  await page.waitForTimeout(7200)
  await page.getByLabel(/Intervalo/).selectOption('0')

  const captured = await page.evaluate(() => {
    const s = window.__stmprStore.getState()
    const asset = s.project.assets.find((a) => a.frames)
    return asset?.frames?.length ?? 0
  })
  expect(captured).toBeGreaterThanOrEqual(2)
  expect(captured).toBeLessThanOrEqual(4)
})
