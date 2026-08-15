/**
 * Unit tests for the pure timing math.
 *
 * Run with `npm test` (Node's built-in runner + TypeScript type stripping).
 * These cover the arithmetic that silently corrupts a project when it drifts:
 * frame indexing, timecode rounding, clip packing and snapping.
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  findFreeStart,
  formatTimecode,
  frameIndexAt,
  sequenceDuration,
  snapTime,
  tickStep,
} from '../src/core/time.ts'

test('formatTimecode counts frames, not hundredths', () => {
  assert.equal(formatTimecode(0, 12), '00:00:00.00')
  // 4.5 s at 12 fps is frame 54 → 4 s + 6 frames.
  assert.equal(formatTimecode(4.5, 12), '00:00:04.06')
  assert.equal(formatTimecode(18, 12), '00:00:18.00')
  assert.equal(formatTimecode(61.5, 24), '00:01:01.12')
})

test('formatTimecode clamps negatives and survives a zero frame rate', () => {
  assert.equal(formatTimecode(-5, 12), '00:00:00.00')
  assert.equal(formatTimecode(1, 0), '00:00:01.00')
})

test('frameIndexAt holds each still for a full frame duration', () => {
  // At 12 fps every still occupies 1/12 s.
  assert.equal(frameIndexAt(0, 12), 0)
  assert.equal(frameIndexAt(0.083, 12), 0)
  assert.equal(frameIndexAt(0.084, 12), 1)
  assert.equal(frameIndexAt(1, 12), 12)
})

test('frameIndexAt scales with playback speed and never goes negative', () => {
  assert.equal(frameIndexAt(1, 12, 2), 24)
  assert.equal(frameIndexAt(1, 12, 0.5), 6)
  assert.equal(frameIndexAt(-3, 12), 0)
})

test('sequenceDuration is the inverse of the frame rate', () => {
  assert.equal(sequenceDuration(48, 12), 4)
  assert.equal(sequenceDuration(120, 12), 10)
  assert.equal(sequenceDuration(48, 24), 2)
  // Double speed halves the run time.
  assert.equal(sequenceDuration(48, 12, 2), 2)
})

test('sequenceDuration returns zero for degenerate input instead of Infinity', () => {
  assert.equal(sequenceDuration(0, 12), 0)
  assert.equal(sequenceDuration(48, 0), 0)
  assert.equal(sequenceDuration(48, 12, 0), 0)
})

test('snapTime snaps the head of a clip to a nearby target', () => {
  assert.equal(snapTime(2.03, 1, [2], 0.1), 2)
})

test('snapTime snaps the tail of a clip to a nearby target', () => {
  // A 1 s clip starting at 0.97 ends at 1.97 — the tail is what is near 2.
  assert.equal(snapTime(0.97, 1, [2], 0.1), 1)
})

test('snapTime leaves the candidate alone when nothing is close', () => {
  assert.equal(snapTime(5, 1, [0, 2], 0.1), 5)
})

test('snapTime never returns a negative start', () => {
  assert.equal(snapTime(0.02, 1, [-0.5], 0.6), 0)
})

test('findFreeStart returns the requested time on an empty track', () => {
  assert.equal(findFreeStart([], 3, 2), 3)
})

test('findFreeStart pushes past an overlapping clip', () => {
  const occupied = [{ start: 0, duration: 4 }]
  assert.equal(findFreeStart(occupied, 2, 1), 4)
})

test('findFreeStart walks a chain of back-to-back clips', () => {
  const occupied = [
    { start: 0, duration: 4 },
    { start: 4, duration: 2 },
    { start: 6, duration: 1 },
  ]
  assert.equal(findFreeStart(occupied, 0, 1), 7)
})

test('findFreeStart handles clips supplied out of order', () => {
  const occupied = [
    { start: 6, duration: 1 },
    { start: 0, duration: 4 },
    { start: 4, duration: 2 },
  ]
  assert.equal(findFreeStart(occupied, 0, 1), 7)
})

test('findFreeStart keeps a gap that is big enough', () => {
  const occupied = [
    { start: 0, duration: 1 },
    { start: 5, duration: 1 },
  ]
  // A 2 s clip fits in the 4 s gap starting at 1.
  assert.equal(findFreeStart(occupied, 1, 2), 1)
})

test('tickStep widens the ruler spacing as the timeline zooms out', () => {
  assert.equal(tickStep(400), 0.25)
  assert.equal(tickStep(20), 5)
  // Extremely zoomed out falls back to the coarsest step.
  assert.equal(tickStep(0.1), 120)
})
