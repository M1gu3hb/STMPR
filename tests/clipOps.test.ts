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

test('left-trim outward clamps at the timeline origin and at source tick zero', () => {
  const clip = seq({ start: 0.5, duration: 3, sourceTickOffset: 2 })
  const patch = trimClipLeft(clip, -2)
  assert.equal(patch.start, 0)
  assert.equal(patch.sourceTickOffset, 0)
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
