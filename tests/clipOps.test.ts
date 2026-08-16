/** Trim semantics: content under the playhead must not move when an edge moves. */

import test from 'node:test'
import assert from 'node:assert/strict'

import { resizeClipRight, trimClipLeft } from '../src/state/clipOps.ts'
import type { Clip } from '../src/state/types.ts'

function seq(partial: Partial<Clip> = {}): Clip {
  return {
    id: 'c1',
    trackId: 'v1',
    kind: 'sequence',
    name: 'seq',
    start: 2,
    duration: 4,
    fps: 12,
    speed: 1,
    sourceTickOffset: 0,
    ...partial,
  }
}

test('left-trim of a sequence advances start, duration and source ticks together', () => {
  const patch = trimClipLeft(seq(), 1)
  assert.equal(patch.start, 3)
  assert.equal(patch.duration, 3)
  assert.equal(patch.sourceTickOffset, 12)
})

test('left-trim honours speed when consuming source', () => {
  const patch = trimClipLeft(seq({ speed: 2 }), 1)
  assert.equal(patch.sourceTickOffset, 24)
})

test('left-trim outward (negative delta) restores previously trimmed source', () => {
  const clip = seq({ start: 3, duration: 3, sourceTickOffset: 12 })
  const patch = trimClipLeft(clip, -1)
  assert.equal(patch.start, 2)
  assert.equal(patch.duration, 4)
  assert.equal(patch.sourceTickOffset, 0)
})

/**
 * Corrected expectation.
 *
 * This test used to assert `start === 0`: dragging the left edge outwards moved the
 * clip to the timeline origin even when only 2 source ticks were left to recover.
 * That reserved 0.5 s of timeline backed by 0.167 s of footage — the clip showed
 * frames that do not exist. The rule now is that the outward drag stops at source
 * tick zero, so the edge lands wherever the recovered source puts it (and never
 * before the timeline origin).
 */
test('left-trim outward stops at source tick zero, not at the timeline origin', () => {
  const clip = seq({ start: 0.5, duration: 3, sourceTickOffset: 2 })
  const patch = trimClipLeft(clip, -2)

  assert.equal(patch.sourceTickOffset, 0) // toda la fuente disponible, ni un tick más
  // 36 ticks + los 2 recuperados = 38 ticks a 12 fps.
  assert.ok(Math.abs((patch.duration ?? 0) - 38 / 12) < 1e-9)
  // El borde se mueve exactamente lo que la fuente permite: 2 ticks = 1/6 s.
  assert.ok(Math.abs((patch.start ?? -1) - (0.5 - 2 / 12)) < 1e-9)
  assert.ok((patch.start ?? -1) >= 0)
})

test('left-trim outward nunca deja el clip antes del origen del timeline', () => {
  // Mucha fuente por recuperar (60 ticks) pero el clip empieza casi en cero.
  const clip = seq({ start: 0.1, duration: 3, sourceTickOffset: 60 })
  const patch = trimClipLeft(clip, -5)

  assert.ok((patch.start ?? -1) >= 0)
  // Se movió hacia la izquierda, pero cuantizado a la rejilla de ticks (1/12 s):
  // el borde cae en un frame real, no en un punto arbitrario.
  assert.ok((patch.start ?? 1) < 0.1)
  assert.equal(patch.sourceTickOffset, 59)
})

test('left-trim of video/audio advances sourceStartSec by delta×speed', () => {
  const video = seq({ kind: 'video', sourceTickOffset: undefined, sourceStartSec: 1, speed: 2 })
  const patch = trimClipLeft(video, 0.5)
  assert.equal(patch.sourceStartSec, 2)
})

test('left-trim of an effect advances its phase', () => {
  const fx = seq({ kind: 'effect', sourceTickOffset: undefined, phaseOffsetSec: 0.2 })
  const patch = trimClipLeft(fx, 0.3)
  assert.ok(Math.abs((patch.phaseOffsetSec ?? 0) - 0.5) < 1e-9)
})

test('left-trim refuses to collapse the clip below a sliver', () => {
  const patch = trimClipLeft(seq({ duration: 1 }), 5)
  assert.ok((patch.duration ?? 0) >= 0.05)
})

test('right-resize of an unsplit effect stretches its conceptual length', () => {
  const fx = seq({ kind: 'effect', phaseOffsetSec: 0, sourceDurationSec: 4 })
  const patch = resizeClipRight(fx, 6)
  assert.equal(patch.duration, 6)
  assert.equal(patch.sourceDurationSec, 6)
})

test('right-resize of a split effect keeps the original timing', () => {
  const fx = seq({ kind: 'effect', phaseOffsetSec: 1, sourceDurationSec: 4 })
  const patch = resizeClipRight(fx, 6)
  assert.equal(patch.duration, 6)
  assert.equal(patch.sourceDurationSec, undefined)
})
