/**
 * Regression tests for the core bugs fixed in the MVP pass:
 *  - holds/ticks arithmetic (granular frame editor)
 *  - split source-offset semantics for every clip kind
 *  - FPS retiming through ticks (the getFrames()/frameCount() bug)
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  clipTickAt,
  frameIndexAtTick,
  splitSourceOffsets,
  ticksDuration,
  totalTicks,
} from '../src/core/time.ts'

const F = (hold: number, enabled = true) => ({ hold, enabled })

test('totalTicks sums holds and skips disabled frames', () => {
  assert.equal(totalTicks([]), 0)
  assert.equal(totalTicks([F(1), F(1), F(1)]), 3)
  assert.equal(totalTicks([F(2), F(3)]), 5)
  assert.equal(totalTicks([F(2), F(3, false), F(1)]), 3)
})

test('totalTicks clamps degenerate holds to one tick', () => {
  assert.equal(totalTicks([F(0), F(-5)]), 2)
})

test('frameIndexAtTick honours holds', () => {
  const frames = [F(2), F(1), F(3)]
  // ticks: 0,1 → frame 0; 2 → frame 1; 3,4,5 → frame 2
  assert.equal(frameIndexAtTick(frames, 0), 0)
  assert.equal(frameIndexAtTick(frames, 1), 0)
  assert.equal(frameIndexAtTick(frames, 2), 1)
  assert.equal(frameIndexAtTick(frames, 3), 2)
  assert.equal(frameIndexAtTick(frames, 5), 2)
})

test('frameIndexAtTick skips disabled frames entirely', () => {
  const frames = [F(1), F(1, false), F(1)]
  assert.equal(frameIndexAtTick(frames, 0), 0)
  // The disabled middle frame never shows: tick 1 lands on the third frame.
  assert.equal(frameIndexAtTick(frames, 1), 2)
})

test('frameIndexAtTick clamps past the end to the last enabled frame', () => {
  const frames = [F(1), F(1), F(2, false)]
  assert.equal(frameIndexAtTick(frames, 99), 1)
})

test('frameIndexAtTick returns -1 when nothing is enabled', () => {
  assert.equal(frameIndexAtTick([], 0), -1)
  assert.equal(frameIndexAtTick([F(1, false)], 0), -1)
})

test('ticksDuration matches holds-aware sequence length', () => {
  // 10 photos held ×2 at 12 fps = 20 ticks → 1.667 s
  assert.ok(Math.abs(ticksDuration(20, 12) - 20 / 12) < 1e-9)
  assert.equal(ticksDuration(48, 12), 4)
  assert.equal(ticksDuration(48, 6), 8) // the FPS-change regression: 6 FPS doubles time
  assert.equal(ticksDuration(48, 12, 2), 2)
  assert.equal(ticksDuration(0, 12), 0)
})

test('clipTickAt applies the source tick offset (split continuation)', () => {
  // A clip split 1 s in at 12 fps: right half starts at source tick 12.
  assert.equal(clipTickAt(0, 12, 1, 12), 12)
  assert.equal(clipTickAt(0.5, 12, 1, 12), 18)
})

// ---------------------------------------------------------------- split offsets

test('split of a sequence continues at the correct source tick', () => {
  const clip = { kind: 'sequence', fps: 12, speed: 1, sourceTickOffset: 0 }
  const right = splitSourceOffsets(clip, 2) // split 2 s in
  assert.equal(right.sourceTickOffset, 24)
})

test('split of an already-split sequence accumulates offsets', () => {
  const clip = { kind: 'sequence', fps: 12, speed: 1, sourceTickOffset: 24 }
  const right = splitSourceOffsets(clip, 1)
  assert.equal(right.sourceTickOffset, 36)
})

test('split of a sequence honours playback speed', () => {
  const clip = { kind: 'sequence', fps: 12, speed: 2, sourceTickOffset: 0 }
  // 1 s of timeline at 2× consumes 24 source ticks.
  assert.equal(splitSourceOffsets(clip, 1).sourceTickOffset, 24)
})

test('split of video and audio advances sourceStartSec', () => {
  assert.equal(
    splitSourceOffsets({ kind: 'video', speed: 1, sourceStartSec: 0 }, 1.5).sourceStartSec,
    1.5,
  )
  assert.equal(
    splitSourceOffsets({ kind: 'audio', speed: 1, sourceStartSec: 2 }, 0.5).sourceStartSec,
    2.5,
  )
  // Speed matters: 1 s of timeline at 2× is 2 s of source.
  assert.equal(
    splitSourceOffsets({ kind: 'video', speed: 2, sourceStartSec: 0 }, 1).sourceStartSec,
    2,
  )
})

test('split of an effect advances its phase, so the right half does not restart', () => {
  assert.equal(splitSourceOffsets({ kind: 'effect' }, 0.4).phaseOffsetSec, 0.4)
  assert.equal(
    splitSourceOffsets({ kind: 'effect', phaseOffsetSec: 0.3 }, 0.4).phaseOffsetSec,
    0.7,
  )
})

test('split of text/image needs no source mapping', () => {
  assert.deepEqual(splitSourceOffsets({ kind: 'text' }, 1), {})
  assert.deepEqual(splitSourceOffsets({ kind: 'image' }, 1), {})
})
