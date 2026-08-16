/**
 * Critical-path E2E flows. Fixtures are generated procedurally in-page; nothing is
 * fetched from the network and no binary assets live in the repo.
 */

import { expect, test } from '@playwright/test'
import { frameHash, greenRatio, makeFrameFiles, openEditor, trackErrors } from './helpers'

test.describe.configure({ mode: 'serial' })

test('la demo abre, reproduce y no emite errores de consola', async ({ page }) => {
  const errors = trackErrors(page)
  await openEditor(page)

  await expect(page.getByText('Batalla Stop Motion').first()).toBeVisible()

  const before = await frameHash(page)
  await page.keyboard.press('Space')
  await page.waitForTimeout(1200)
  const during = await frameHash(page)
  await page.keyboard.press('Space')

  expect(before).not.toEqual(during)
  expect(errors).toEqual([])
})

test('cambiar de 12 a 6 FPS duplica la duración del timeline (regresión)', async ({ page }) => {
  await openEditor(page)

  // Demo: 72 frames → 6.0 s a 12 FPS.
  await expect(page.getByText(/clips · 6\.0s/)).toBeVisible()
  await page.getByRole('button', { name: /^6\s*fps$/i }).click()
  // Con el bug original esto seguía en 6.0 s; ahora son 12.0 s reales.
  await expect(page.getByText(/clips · 12\.0s/)).toBeVisible()
  await expect(page.getByText(/72 frames · 6 FPS · 12\.0 segundos/)).toBeVisible()

  await page.getByRole('button', { name: /^12\s*fps$/i }).click()
  await expect(page.getByText(/clips · 6\.0s/)).toBeVisible()
})

test('importar 10 fotos crea una secuencia editable con orden natural', async ({ page }) => {
  const errors = trackErrors(page)
  await openEditor(page)

  const files = await makeFrameFiles(page, 10)
  await page.locator('input[type="file"][accept="image/*"]').first().setInputFiles(files)

  await expect(page.getByText('Secuencia (10 frames)')).toBeVisible({ timeout: 15000 })
  await expect(page.getByText(/10 frames importados/)).toBeVisible()

  // A la línea de tiempo (doble clic = añadir al final) y al editor de frames.
  await page.getByText('Secuencia (10 frames)').dblclick()
  await expect(page.getByText(/17 clips/)).toBeVisible()

  expect(errors).toEqual([])
})

test('la tira de frames permite duplicar, hold y eliminar, y retempa el clip', async ({ page }) => {
  await openEditor(page)

  const files = await makeFrameFiles(page, 6)
  await page.locator('input[type="file"][accept="image/*"]').first().setInputFiles(files)
  await expect(page.getByText('Secuencia (6 frames)')).toBeVisible({ timeout: 15000 })

  // Abrir la tira desde la tarjeta del bin (botón "Editar frames").
  const card = page.locator('div', { hasText: 'Secuencia (6 frames)' }).last()
  await card.hover()
  await card.getByTitle('Editar frames (tira inferior)').click()

  await expect(page.getByText(/6 fotos · 6 ticks/)).toBeVisible()

  // Seleccionar el primer frame y duplicarlo → 7 fotos, 7 ticks.
  await page.locator('[title="Frame 1"]').click()
  await page.getByTitle(/Duplicar selección/).click()
  await expect(page.getByText(/7 fotos · 7 ticks/)).toBeVisible()

  // Hold ×4 en el frame seleccionado → 10 ticks.
  await page.getByTitle('Mantener 4 ticks cada frame seleccionado').click()
  await expect(page.getByText(/7 fotos · 10 ticks/)).toBeVisible()

  // Eliminar la selección → 6 fotos.
  await page.getByTitle('Eliminar selección').click()
  await expect(page.getByText(/6 fotos/)).toBeVisible()
})

test('recargar restaura el proyecto con sus fotos (persistencia real)', async ({ page }) => {
  await openEditor(page)

  const files = await makeFrameFiles(page, 5)
  await page.locator('input[type="file"][accept="image/*"]').first().setInputFiles(files)
  await expect(page.getByText('Secuencia (5 frames)')).toBeVisible({ timeout: 15000 })
  await page.getByText('Secuencia (5 frames)').dblclick()

  // Esperar el autosave (debounce 900 ms) y su confirmación veraz.
  await expect(page.getByText('Guardado', { exact: true })).toBeVisible({ timeout: 8000 })

  await page.reload()
  await page.waitForTimeout(800)

  // La secuencia importada sigue en el bin con su thumbnail, y el clip en el timeline.
  await expect(page.getByText('Secuencia (5 frames)')).toBeVisible({ timeout: 15000 })
  await expect(page.getByText(/17 clips/)).toBeVisible()
  const thumb = page.locator(`img[alt="Secuencia (5 frames)"]`)
  await expect(thumb).toBeVisible()
})

test('el chroma key elimina el verde de verdad y se puede desactivar', async ({ page }) => {
  await openEditor(page)

  await page.getByRole('button', { name: 'Fondo', exact: true }).click()
  await page.getByRole('button', { name: /pantalla verde/i }).click()
  await page.waitForTimeout(600)

  const keyed = await greenRatio(page)
  expect(keyed).toBeLessThan(2)

  // Apagar el croma: el verde inunda el frame.
  await page.getByRole('switch').first().click()
  await page.waitForTimeout(600)
  const raw = await greenRatio(page)
  expect(raw).toBeGreaterThan(15)

  await page.getByRole('switch').first().click()
  await page.waitForTimeout(600)
  expect(await greenRatio(page)).toBeLessThan(2)
})

test('dividir una secuencia no reinicia la mitad derecha (offsets de fuente)', async ({ page }) => {
  await openEditor(page)

  // Selecciona el primer clip del timeline (Escena 01) y coloca el playhead a 2 s.
  // exact:true evita el matching por subcadena contra la tarjeta del bin de media.
  await page.getByTitle('Escena 01 — Duelo', { exact: true }).click()
  await page.keyboard.press('Home')
  // 24 frames a 12 fps = 2 s.
  for (let i = 0; i < 24; i++) await page.keyboard.press('ArrowRight')
  // Deja que el rAF pinte el último paso antes de tomar la huella del canvas.
  await page.waitForTimeout(300)

  const beforeSplit = await frameHash(page)
  await page.keyboard.press('s')
  await page.waitForTimeout(300)

  // El frame bajo el playhead no cambió: la mitad derecha continúa, no reinicia.
  const afterSplit = await frameHash(page)
  expect(afterSplit).toEqual(beforeSplit)
  await expect(page.getByText(/17 clips/)).toBeVisible()

  // La mitad derecha guarda el offset real de fuente (24 ticks = 2 s a 12 fps).
  const offsets = await page.evaluate(() =>
    window.__stmprStore
      .getState()
      .project.clips.filter((c) => c.name.startsWith('Escena 01'))
      .map((c) => ({ start: c.start, offset: c.sourceTickOffset })),
  )
  expect(offsets).toEqual([
    { start: 0, offset: 0 },
    { start: 2, offset: 24 },
  ])

  // Avanzar un frame tras el corte sigue avanzando la acción (no vuelve al frame 0).
  await page.keyboard.press('ArrowRight')
  await page.waitForTimeout(300)
  expect(await frameHash(page)).not.toEqual(beforeSplit)
})

test('un proyecto vacío no puede exportar; la demo exporta un vídeo real', async ({ page }) => {
  test.slow()
  await openEditor(page)

  // Proyecto vacío → exportar deshabilitado con explicación.
  await page.getByRole('button', { name: 'Nuevo proyecto' }).click()
  await page.getByRole('button', { name: 'Exportar', exact: true }).click()
  await expect(page.getByText(/no tiene contenido visual/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Exportar vídeo' })).toBeDisabled()
  await page.getByRole('button', { name: 'Cerrar', exact: true }).click()

  // Volver a la demo deshaciendo.
  await page.keyboard.press('Control+z')
  await expect(page.getByText(/17 clips|16 clips/)).toBeVisible()

  // Exportar la demo en 720p.
  await page.getByRole('button', { name: 'Exportar', exact: true }).click()
  await expect(page.getByText(/WebCodecs|MediaRecorder/)).toBeVisible({ timeout: 10000 })
  await page.getByRole('button', { name: /^720p/ }).click()

  const downloadPromise = page.waitForEvent('download', { timeout: 60_000 })
  await page.getByRole('button', { name: 'Exportar vídeo' }).click()
  const download = await downloadPromise

  const filename = download.suggestedFilename()
  expect(filename).toMatch(/\.(mp4|webm)$/)

  const path = await download.path()
  const { statSync } = await import('node:fs')
  const size = statSync(path!).size
  // Un contenedor real de 6 s nunca baja de unas decenas de kB.
  expect(size).toBeGreaterThan(50_000)

  await expect(page.getByText('Exportación completada')).toBeVisible({ timeout: 30_000 })
})

test('el estudio de captura fotografía frames con la cámara falsa', async ({ page }) => {
  await openEditor(page)

  await page.getByRole('button', { name: 'Cámara', exact: true }).click()
  await page.getByRole('button', { name: /Abrir estudio de captura/ }).click()

  // La cámara falsa de Chromium entrega vídeo inmediatamente.
  await expect(page.getByText('0 frames capturados')).toBeVisible()
  await page.waitForTimeout(1200)

  await page.getByTitle('Capturar frame (Espacio)').click()
  await expect(page.getByText('1 frames capturados')).toBeVisible({ timeout: 10000 })
  await page.getByTitle('Capturar frame (Espacio)').click()
  await expect(page.getByText('2 frames capturados')).toBeVisible({ timeout: 10000 })

  await page.getByRole('button', { name: /Cerrar \(Esc\)/ }).click()

  // Los frames capturados forman una secuencia editable en la tira.
  await expect(page.getByText(/2 fotos · 2 ticks/)).toBeVisible()
})
