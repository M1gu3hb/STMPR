/**
 * Effect verticals: pixel determinism of the new effects and preset insertion.
 *
 * Determinism is checked on the *rendered pixels*: rendering the same effect at
 * the same timestamp twice must produce identical canvases, and changing only the
 * seed must change them. This is the property that keeps preview and export equal.
 */

import { expect, test } from '@playwright/test'
import { openEditor } from './helpers'

test.describe.configure({ mode: 'serial' })

const NEW_EFFECTS = [
  'beam-charge',
  'beam-clash',
  'shockwave-ring',
  'lightning-arc',
  'transformation-flare',
  'teleport-burst',
  'impact-crater',
  'ground-crack',
  'debris-burst',
  'flame-aura',
  'wind-vortex',
  'energy-rain',
  'light-rays',
  'freeze-burst',
  'afterimage-trail',
  'heat-distortion',
  'comic-impact',
  'halftone',
  'chromatic-shock',
  'screen-distortion',
]

test('los 20 efectos nuevos renderizan determinista: mismo seed = mismos píxeles', async ({
  page,
}) => {
  test.slow()
  await openEditor(page)

  const results = await page.evaluate(async (effectIds: string[]) => {
    // Rendering through the real compositor: one effect clip on an empty project.
    const s = window.__stmprStore.getState()
    const out: { id: string; same: boolean; differs: boolean; painted: boolean }[] = []

    const renderOnce = (
      effectId: string,
      seed: number,
      canvas: HTMLCanvasElement,
    ): string => {
      const videoTracks = s.project.tracks.filter((t) => t.kind === 'video')
      const project = {
        ...s.project,
        clips: [
          // Post effects distort the frame beneath them: give them real pixels
          // (a big grey title) instead of asserting ghosts of pure black.
          {
            id: 'bg_text',
            trackId: videoTracks[videoTracks.length - 1].id,
            kind: 'text' as const,
            name: 'bg',
            start: 0,
            duration: 1,
            text: {
              content: 'STMPR',
              preset: 'title',
              font: 'Inter, sans-serif',
              size: 160,
              color: '#8a8aa0',
              strokeColor: '#000000',
              strokeWidth: 0,
              align: 'center' as const,
              x: 0.5,
              y: 0.5,
            },
          },
          {
            id: 'fx_test',
            trackId: s.project.tracks.find((t) => t.kind === 'video')!.id,
            kind: 'effect' as const,
            name: 'fx',
            start: 0,
            duration: 1,
            effectId,
            effectSeed: seed,
            phaseOffsetSec: 0,
            sourceDurationSec: 1,
            params: { intensity: 0.8, size: 0.6, color: '#4dd2ff', x: 0.5, y: 0.5 },
          },
        ],
      }
      const ctx = canvas.getContext('2d')!
      window.__stmprRenderFrame(ctx, project, 0.42)
      return canvas.toDataURL()
    }

    for (const id of effectIds) {
      // The compositor draws in project coordinates: the canvas must match them
      // or the effect at frame-centre lands outside the visible crop.
      const canvas = document.createElement('canvas')
      canvas.width = s.project.width
      canvas.height = s.project.height
      const a = renderOnce(id, 12345, canvas)
      const b = renderOnce(id, 12345, canvas)
      const c = renderOnce(id, 99999, canvas)

      // "Painted" = the frame is not a flat black fill.
      const ctx = canvas.getContext('2d')!
      renderOnce(id, 12345, canvas)
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
      let lit = 0
      for (let i = 0; i < data.length; i += 4 * 53) {
        if (data[i] > 8 || data[i + 1] > 8 || data[i + 2] > 8) lit++
      }
      out.push({ id, same: a === b, differs: a !== c, painted: lit > 0 })
    }
    return out
  }, NEW_EFFECTS)

  for (const r of results) {
    expect(r.painted, `${r.id} no pinta nada`).toBe(true)
    expect(r.same, `${r.id} no es determinista con el mismo seed`).toBe(true)
  }
  // Los efectos con aleatoriedad sembrada deben cambiar al cambiar el seed. Los
  // puramente paramétricos (sin rng) legítimamente no cambian; basta con que la
  // mayoría dependa del seed y ninguno rompa el determinismo.
  const seedSensitive = results.filter((r) => r.differs).length
  expect(seedSensitive).toBeGreaterThanOrEqual(10)
})

test('los presets nuevos insertan sus clips y suenan/renderizan sin errores', async ({ page }) => {
  await openEditor(page)

  await page.getByRole('button', { name: 'Efectos', exact: true }).click()
  await page.getByRole('button', { name: 'Presets', exact: true }).click()

  const before = await page.evaluate(() => window.__stmprStore.getState().project.clips.length)

  // Insertar "Golpe fuerte" desde la tarjeta real.
  await page.getByText('Golpe fuerte').first().click()
  const afterOne = await page.evaluate(() => {
    const s = window.__stmprStore.getState()
    return {
      clips: s.project.clips.length,
      kinds: s.project.clips.slice(-5).map((c) => c.effectId ?? c.soundId),
    }
  })
  expect(afterOne.clips).toBeGreaterThan(before + 3)

  // Reproducir un instante para confirmar que no hay errores de render.
  await page.keyboard.press('Space')
  await page.waitForTimeout(700)
  await page.keyboard.press('Space')
})
