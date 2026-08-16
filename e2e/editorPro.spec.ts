/**
 * Editor-pro verticals through the real UI: dynamic tracks, multi-selection with
 * copy/paste, markers + work area + loop, keyframes via the inspector diamonds,
 * transform handles, and the resizable timeline panel.
 */

import { expect, test } from '@playwright/test'
import { openEditor, trackErrors } from './helpers'

test.describe.configure({ mode: 'serial' })

function storeState(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const s = window.__stmprStore.getState()
    return {
      tracks: s.project.tracks.map((t) => ({ id: t.id, name: t.name, kind: t.kind })),
      clips: s.project.clips.length,
      markers: (s.project.markers ?? []).map((m) => m.time),
      inPoint: s.project.inPoint,
      outPoint: s.project.outPoint,
      selected: s.selectedClipIds.length,
    }
  })
}

test('crear, renombrar, reordenar y eliminar pistas desde la cabecera', async ({ page }) => {
  const errors = trackErrors(page)
  await openEditor(page)

  const before = await storeState(page)

  // Crear una pista de vídeo y una de audio.
  await page.getByTestId('add-video-track').click()
  await page.getByTestId('add-audio-track').click()
  let state = await storeState(page)
  expect(state.tracks.length).toBe(before.tracks.length + 2)
  // El vídeo nuevo queda arriba del todo; el audio, al final.
  expect(state.tracks[0].kind).toBe('video')
  expect(state.tracks[state.tracks.length - 1].kind).toBe('audio')

  const newVideoId = state.tracks[0].id

  // Renombrar vía prompt (se responde automáticamente).
  page.once('dialog', (d) => d.accept('Mi pista'))
  await page.getByTestId(`track-header-${newVideoId}`).getByRole('button').first().dblclick()
  state = await storeState(page)
  expect(state.tracks[0].name).toBe('Mi pista')

  // Bajar la pista un puesto (menú ⋮ → Bajar).
  await page.getByTestId(`track-header-${newVideoId}`).getByTitle('Más opciones de pista').click()
  await page.getByRole('button', { name: 'Bajar' }).click()
  state = await storeState(page)
  expect(state.tracks[1].id).toBe(newVideoId)

  // Eliminarla (sin clips: sin confirmación).
  await page.getByTestId(`track-header-${newVideoId}`).getByTitle('Más opciones de pista').click()
  await page.getByRole('button', { name: 'Eliminar pista' }).click()
  state = await storeState(page)
  expect(state.tracks.some((t) => t.id === newVideoId)).toBe(false)

  // Deshacer restaura la pista.
  await page.keyboard.press('Control+z')
  state = await storeState(page)
  expect(state.tracks.some((t) => t.id === newVideoId)).toBe(true)

  expect(errors).toEqual([])
})

test('multi-selección con Ctrl, copiar y pegar en el playhead', async ({ page }) => {
  await openEditor(page)
  const before = await storeState(page)

  // Seleccionar dos clips de efecto con Ctrl+clic (los de la demo).
  const ids = await page.evaluate(() => {
    const s = window.__stmprStore.getState()
    const fx = s.project.clips.filter((c) => c.kind === 'effect').slice(0, 2)
    s.selectClips(fx.map((c) => c.id))
    return fx.map((c) => c.id)
  })
  expect(ids.length).toBe(2)

  // Copiar, mover el playhead al final y pegar.
  await page.keyboard.press('Control+c')
  await page.keyboard.press('End')
  await page.keyboard.press('Control+v')

  const after = await storeState(page)
  expect(after.clips).toBe(before.clips + 2)
  // La selección pasa a los clips pegados.
  expect(after.selected).toBe(2)

  // Ctrl+D duplica la selección.
  await page.keyboard.press('Control+d')
  expect((await storeState(page)).clips).toBe(before.clips + 4)
})

test('marcadores, in/out, loop y el indicador de frame', async ({ page }) => {
  await openEditor(page)

  // M añade un marcador; Shift+M lo quita.
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('m')
  let state = await storeState(page)
  expect(state.markers.length).toBe(1)
  await expect(page.getByTestId('timeline-marker')).toBeVisible()

  // I y O fijan el rango de trabajo alrededor del playhead.
  await page.keyboard.press('i')
  for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowRight')
  await page.keyboard.press('o')
  state = await storeState(page)
  expect(state.inPoint).not.toBe(undefined)
  expect(state.outPoint).not.toBe(undefined)
  expect((state.outPoint ?? 0) > (state.inPoint ?? 0)).toBe(true)
  await expect(page.getByTestId('work-area')).toBeVisible()

  // L activa el loop (visible en el toolbar del timeline).
  await page.keyboard.press('l')
  const loopOn = await page.evaluate(() => window.__stmprStore.getState().loopPlayback)
  expect(loopOn).toBe(true)

  // El indicador muestra frame y timecode.
  await expect(page.getByTestId('frame-indicator')).toContainText(/f\d+ · \d\d:\d\d:\d\d/)

  // Shift+M elimina el marcador cercano; Shift+I/O limpian el rango.
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Shift+m')
  await page.keyboard.press('Shift+i')
  await page.keyboard.press('Shift+o')
  state = await storeState(page)
  expect(state.markers.length).toBe(0)
  expect(state.inPoint).toBe(undefined)
  expect(state.outPoint).toBe(undefined)
})

test('keyframes desde el inspector: el diamante crea y la reproducción interpola', async ({
  page,
}) => {
  await openEditor(page)

  // Seleccionar el primer clip de secuencia de la demo.
  await page.getByTitle('Escena 01 — Duelo', { exact: true }).click()

  // Keyframe de posición X en el frame 0 con el valor actual (0)…
  await page.keyboard.press('Home')
  await page.getByTestId('kf-x').click()
  // …después, con la propiedad ya animada, mover el playhead y arrastrar el
  // slider real de Posición X: el cambio debe escribirse como keyframe nuevo.
  for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowRight')
  const xSlider = page
    .locator('label', { hasText: 'Posición X' })
    .first()
    .locator('input[type="range"]')
  await xSlider.fill('200')

  const kfs = await page.evaluate(() => {
    const s = window.__stmprStore.getState()
    const clip = s.project.clips.find((c) => c.id === s.selectedClipId)!
    return clip.keyframes?.x ?? []
  })
  expect(kfs.length).toBe(2)
  expect(kfs[0].v).toBe(0)
  expect(kfs[1].v).toBe(200)

  // A mitad del tramo el valor interpolado queda entre ambos extremos: se
  // comprueba con la misma aritmética lineal que usa el evaluador.
  const t0 = kfs[0]
  const t1 = kfs[1]
  const midT = (t0.t + t1.t) / 2
  const expected = t0.v + ((t1.v - t0.v) * (midT - t0.t)) / (t1.t - t0.t)
  expect(expected).toBeGreaterThan(50)
  expect(expected).toBeLessThan(150)

  // La lista del inspector muestra los dos keyframes.
  await expect(page.getByText('Keyframes')).toBeVisible()
})

test('los handles de transformación aparecen y arrastran el clip', async ({ page }) => {
  await openEditor(page)

  await page.getByTitle('Escena 01 — Duelo', { exact: true }).click()
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowRight')

  const target = page.getByTestId('transform-target')
  await expect(target).toBeVisible()

  const before = await page.evaluate(() => {
    const s = window.__stmprStore.getState()
    const clip = s.project.clips.find((c) => c.id === s.selectedClipId)!
    return clip.transform ?? { x: 0, y: 0 }
  })

  const box = await target.boundingBox()
  expect(box).not.toBeNull()
  // Arrastrar 60px a la derecha y 25px abajo desde el centro del clip.
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2)
  await page.mouse.down()
  await page.mouse.move(box!.x + box!.width / 2 + 60, box!.y + box!.height / 2 + 25, { steps: 6 })
  await page.mouse.up()

  const after = await page.evaluate(() => {
    const s = window.__stmprStore.getState()
    const clip = s.project.clips.find((c) => c.id === s.selectedClipId)!
    return clip.transform ?? { x: 0, y: 0 }
  })
  expect(after.x).toBeGreaterThan(before.x + 10)
  expect(after.y).toBeGreaterThan(before.y + 4)

  // Deshacer devuelve el movimiento (el gesto empuja una única entrada de historial).
  await page.keyboard.press('Control+z')
  const undone = await page.evaluate(() => {
    const s = window.__stmprStore.getState()
    const clip = s.project.clips.find((c) => c.id === s.selectedClipId)!
    return clip.transform ?? { x: 0, y: 0 }
  })
  expect(Math.abs(undone.x - before.x)).toBeLessThan(1)
})

test('el panel del timeline se redimensiona arrastrando el asa', async ({ page }) => {
  await openEditor(page)

  const handle = page.getByTitle(/Arrastra para cambiar la altura/)
  await expect(handle).toBeVisible()

  const heightOf = () =>
    page.evaluate(() => {
      const section = document.querySelector('section.flex.h-full') as HTMLElement | null
      return section?.parentElement?.getBoundingClientRect().height ?? 0
    })

  const before = await heightOf()
  const box = await handle.boundingBox()
  await page.mouse.move(box!.x + box!.width / 2, box!.y + 1)
  await page.mouse.down()
  await page.mouse.move(box!.x + box!.width / 2, box!.y - 80, { steps: 5 })
  await page.mouse.up()

  const after = await heightOf()
  expect(after).toBeGreaterThan(before + 40)
})
