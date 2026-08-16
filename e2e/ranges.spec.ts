/**
 * Source-range verticals through the real UI.
 *
 * The regression: split a sequence, then change a hold in the frame strip, and both
 * halves grew to "my offset → end of the asset", producing overlapping scenes with
 * invented duration. Everything here drives the actual controls; the store is only
 * read for the numeric assertions.
 */

import { expect, test } from '@playwright/test'
import { makeFrameFiles, openEditor, trackErrors } from './helpers'

test.describe.configure({ mode: 'serial' })

interface ClipShape {
  id: string
  start: number
  duration: number
  offset?: number
  span?: number
  follows?: boolean
}

async function sequenceClips(page: import('@playwright/test').Page): Promise<ClipShape[]> {
  return page.evaluate(() =>
    window.__stmprStore
      .getState()
      .project.clips.filter((c) => c.kind === 'sequence')
      .map((c) => ({
        id: c.id,
        start: c.start,
        duration: c.duration,
        offset: c.sourceTickOffset,
        span: c.sourceTickDuration,
        follows: c.followAsset,
      }))
      .sort((a, b) => a.start - b.start),
  )
}

function assertNoOverlap(clips: ClipShape[]) {
  for (let i = 1; i < clips.length; i++) {
    const previousEnd = clips[i - 1].start + clips[i - 1].duration
    expect(
      clips[i].start,
      `el clip ${i} empieza en ${clips[i].start} y el anterior termina en ${previousEnd}`,
    ).toBeGreaterThanOrEqual(previousEnd - 1e-6)
  }
}

/** Imports N photos into a clean project and puts them on the timeline. */
async function importSequence(page: import('@playwright/test').Page, count: number) {
  await page.getByRole('button', { name: 'Nuevo proyecto' }).click()
  const files = await makeFrameFiles(page, count)
  await page.locator('input[type="file"][accept="image/*"]').first().setInputFiles(files)
  await expect(page.getByText(`Secuencia (${count} frames)`)).toBeVisible({ timeout: 20_000 })
  await page.getByTitle(new RegExp(`^Secuencia \\(${count} frames\\) — doble clic`)).dblclick()
  await expect.poll(() => sequenceClips(page).then((c) => c.length)).toBe(1)
}

test('dividir y luego editar holds no solapa los clips ni inventa duración', async ({ page }) => {
  test.slow()
  const errors = trackErrors(page)
  await openEditor(page)
  await importSequence(page, 12)

  // 12 fotos a 12 fps = 1 s. Cortar por la mitad (0.5 s).
  const initial = await sequenceClips(page)
  expect(initial[0].follows).toBe(true)
  expect(initial[0].duration).toBeCloseTo(1, 5)

  await page.keyboard.press('Home')
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight')
  await page.keyboard.press('s')

  const afterSplit = await sequenceClips(page)
  expect(afterSplit.length).toBe(2)
  assertNoOverlap(afterSplit)
  // Ambas mitades quedan con rango fijo y suman los 12 ticks originales.
  expect(afterSplit[0].follows).toBe(false)
  expect(afterSplit[1].follows).toBe(false)
  expect((afterSplit[0].span ?? 0) + (afterSplit[1].span ?? 0)).toBe(12)

  // Ahora la edición que rompía todo: subir el hold de un frame desde la tira.
  await page.getByTitle(/^Secuencia \(12 frames\) — doble clic/).hover()
  await page.getByTitle('Editar frames (tira inferior)').click()
  await expect(page.getByText(/12 fotos · 12 ticks/)).toBeVisible()
  await page.locator('[title="Frame 1"]').click()
  await page.getByTitle('Mantener 4 ticks cada frame seleccionado').click()
  await expect(page.getByText(/12 fotos · 15 ticks/)).toBeVisible()

  const afterHold = await sequenceClips(page)
  expect(afterHold.length).toBe(2)
  assertNoOverlap(afterHold)
  // El rango total se conserva: nadie se ha comido el asset entero.
  expect((afterHold[0].span ?? 0) + (afterHold[1].span ?? 0)).toBe(12)

  expect(errors).toEqual([])
})

test('borrar frames tras un split recorta el rango en lugar de expandirlo', async ({ page }) => {
  test.slow()
  await openEditor(page)
  await importSequence(page, 12)

  await page.keyboard.press('Home')
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight')
  await page.keyboard.press('s')
  expect((await sequenceClips(page)).length).toBe(2)

  // Eliminar las últimas fotos desde la tira.
  await page.getByTitle(/^Secuencia \(12 frames\) — doble clic/).hover()
  await page.getByTitle('Editar frames (tira inferior)').click()
  await page.locator('[title="Frame 12"]').click()
  await page.locator('[title="Frame 9"]').click({ modifiers: ['Shift'] })
  await page.getByTitle('Eliminar selección').click()
  await expect(page.getByText(/8 fotos · 8 ticks/)).toBeVisible()

  const clips = await sequenceClips(page)
  assertNoOverlap(clips)
  // La primera mitad conserva sus 6 ticks; la segunda se recorta a los 2 que quedan.
  expect(clips[0].span).toBe(6)
  expect(clips[1].span).toBe(2)
  expect(clips[0].duration + clips[1].duration).toBeCloseTo(8 / 12, 5)
})

test('el trim derecho no reserva tiempo sin fuente detrás', async ({ page }) => {
  test.slow()
  await openEditor(page)
  await importSequence(page, 12)

  // Forzar un rango imposible (30 s = 360 ticks) sobre un asset de 12 ticks, y
  // comprobar que el siguiente retiming — el que dispara cualquier edición de la
  // tira — lo acota a la fuente real en vez de conservar la duración inventada.
  const clamped = await page.evaluate(() => {
    const state = window.__stmprStore.getState()
    const clip = state.project.clips.find((c) => c.kind === 'sequence')!
    state.updateClip(clip.id, {
      followAsset: false,
      sourceTickOffset: 0,
      sourceTickDuration: 360,
      duration: 30,
    })

    const assetId = state.project.assets.find((a) => a.kind === 'sequence')!.id
    window.__stmprStore.getState().updateFrames(assetId, (fs) => fs)

    const after = window.__stmprStore.getState().project.clips.find((c) => c.id === clip.id)!
    return { duration: after.duration, span: after.sourceTickDuration }
  })

  expect(clamped.span).toBe(12)
  expect(clamped.duration).toBeCloseTo(1, 5)
})
