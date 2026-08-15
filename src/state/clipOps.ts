/**
 * Trim/resize operations with real source semantics, shared by the timeline's edge
 * handles and the inspector, so both edit paths behave identically.
 */

// Explicit .ts extensions so Node's type-stripping test runner can import this
// module directly (Vite resolves them identically).
import type { Clip } from './types.ts'
import { frameIndexAt } from '../core/time.ts'

/**
 * Trims `deltaSec` off the clip's left edge (positive delta shrinks the clip).
 * The content shown at any timeline instant does not move — the source offset
 * advances by exactly what was cut, per clip kind.
 */
export function trimClipLeft(clip: Clip, deltaSec: number): Partial<Clip> {
  const maxDelta = clip.duration - 0.05
  const delta = Math.max(-clip.start, Math.min(maxDelta, deltaSec))
  if (Math.abs(delta) < 1e-6) return {}

  const patch: Partial<Clip> = {
    start: clip.start + delta,
    duration: clip.duration - delta,
  }
  const speed = clip.speed ?? 1

  if (clip.kind === 'sequence') {
    const currentOffset = Math.max(0, Math.floor(clip.sourceTickOffset ?? 0))
    const deltaTicks =
      delta >= 0
        ? frameIndexAt(delta, clip.fps ?? 12, speed)
        : -frameIndexAt(-delta, clip.fps ?? 12, speed)
    patch.sourceTickOffset = Math.max(0, currentOffset + deltaTicks)
  } else if (clip.kind === 'video' || clip.kind === 'audio') {
    patch.sourceStartSec = Math.max(0, (clip.sourceStartSec ?? 0) + delta * speed)
  } else if (clip.kind === 'effect') {
    patch.phaseOffsetSec = Math.max(0, (clip.phaseOffsetSec ?? 0) + delta)
  }
  return patch
}

/**
 * Sets a new duration by moving the right edge. For an unsplit effect the
 * conceptual length stretches with it; a split effect keeps its original timing so
 * the two halves still line up.
 */
export function resizeClipRight(clip: Clip, newDuration: number): Partial<Clip> {
  const duration = Math.max(0.05, newDuration)
  const patch: Partial<Clip> = { duration }

  if (clip.kind === 'effect') {
    const phase = clip.phaseOffsetSec ?? 0
    if (phase === 0) patch.sourceDurationSec = duration
  }
  return patch
}
