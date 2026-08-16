/**
 * Trim/resize operations with real source semantics, shared by the timeline's edge
 * handles and the inspector, so both edit paths behave identically.
 *
 * Trimming does two things at once and both have to stay consistent: it moves the
 * clip's slot on the timeline, and it moves the window into the medium. The second
 * part used to be unbounded — dragging the right edge past the end of the footage
 * produced a slot with nothing behind it, and dragging the left edge outwards
 * invented source before frame zero. Both are now clamped to what the medium
 * actually has, unless the clip opts into `loop`.
 */

// Explicit .ts extensions so Node's type-stripping test runner can import this
// module directly (Vite resolves them identically).
import type { Clip } from './types.ts'
import { frameIndexAt, ticksDuration } from '../core/time.ts'
import { avRange, sequenceRange, MIN_AV_SPAN, MIN_SEQUENCE_TICKS } from './sourceRange.ts'
import { shiftKeyframeMap } from './keyframes.ts'

/**
 * How much source the clip can reach.
 *  - sequences: `ticks` (hold-expanded, enabled-only)
 *  - video/audio: `seconds`
 * Omitted (or zero) means "unbounded", which is right for synthesised sounds and
 * for clips whose asset is not resolvable at the call site.
 */
export interface SourceLimits {
  ticks?: number
  seconds?: number
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/**
 * Trims `deltaSec` off the clip's left edge (positive delta shrinks the clip).
 * The content shown at any timeline instant does not move — the source offset
 * advances by exactly what was cut, per clip kind — and the offset never goes
 * below zero or past the end of the medium.
 */
export function trimClipLeft(
  clip: Clip,
  deltaSec: number,
  limits: SourceLimits = {},
): Partial<Clip> {
  const speed = clip.speed ?? 1
  const maxDelta = clip.duration - 0.05
  let delta = Math.max(-clip.start, Math.min(maxDelta, deltaSec))

  if (clip.kind === 'sequence') {
    const fps = clip.fps ?? 12
    const currentOffset = Math.max(0, Math.floor(clip.sourceTickOffset ?? 0))
    const deltaTicksRaw =
      delta >= 0 ? frameIndexAt(delta, fps, speed) : -frameIndexAt(-delta, fps, speed)
    // Dragging outwards can only recover source that exists before the offset.
    const deltaTicks = Math.max(-currentOffset, deltaTicksRaw)

    const total = limits.ticks ?? 0
    const range = total > 0 ? sequenceRange(clip, total) : { offset: currentOffset, span: 0 }
    const currentSpan =
      total > 0
        ? range.span
        : Math.max(MIN_SEQUENCE_TICKS, Math.round(clip.duration * fps * speed))
    // The right edge stays put, so whatever the left edge eats comes off the span.
    let nextSpan = Math.max(MIN_SEQUENCE_TICKS, currentSpan - deltaTicks)
    let nextOffset = Math.max(0, currentOffset + deltaTicks)
    // Re-derive the slot from the range so the two can never disagree.
    let nextDuration = ticksDuration(nextSpan, fps, speed)

    // The clip can never start before the timeline origin. If the recovered source
    // would push it there, give back only what fits and keep the range honest.
    const rightEdge = clip.start + clip.duration
    if (nextDuration > rightEdge) {
      nextDuration = rightEdge
      const fitted = Math.max(MIN_SEQUENCE_TICKS, Math.round(nextDuration * fps * speed))
      nextOffset = Math.max(0, nextOffset + (nextSpan - fitted))
      nextSpan = fitted
    }

    return {
      start: Math.max(0, rightEdge - nextDuration),
      duration: nextDuration,
      sourceTickOffset: nextOffset,
      sourceTickDuration: nextSpan,
      followAsset: false,
      // Keyframe times are clip-local: content cut from the head shifts them.
      ...(clip.keyframes
        ? { keyframes: shiftKeyframeMap(clip.keyframes, clip.duration - nextDuration) }
        : {}),
    }
  }

  if (clip.kind === 'video' || clip.kind === 'audio') {
    const currentStart = Math.max(0, clip.sourceStartSec ?? 0)
    // Outward drags stop where the medium starts.
    delta = Math.max(delta, -currentStart / speed)
    const consumed = delta * speed

    const total = limits.seconds ?? 0
    const currentSpan =
      total > 0 ? avRange(clip, total).span : Math.max(MIN_AV_SPAN, clip.duration * speed)
    let nextSpan = Math.max(MIN_AV_SPAN, currentSpan - consumed)
    let nextStart = Math.max(0, currentStart + consumed)
    let nextDuration = nextSpan / speed

    const rightEdge = clip.start + clip.duration
    if (nextDuration > rightEdge) {
      nextDuration = rightEdge
      const fitted = Math.max(MIN_AV_SPAN, nextDuration * speed)
      nextStart = Math.max(0, nextStart + (nextSpan - fitted))
      nextSpan = fitted
    }

    return {
      start: Math.max(0, rightEdge - nextDuration),
      duration: nextDuration,
      sourceStartSec: nextStart,
      sourceSpanSec: nextSpan,
      followAsset: false,
      ...(clip.keyframes
        ? { keyframes: shiftKeyframeMap(clip.keyframes, clip.duration - nextDuration) }
        : {}),
    }
  }

  if (Math.abs(delta) < 1e-6) return {}

  const patch: Partial<Clip> = {
    start: clip.start + delta,
    duration: clip.duration - delta,
  }
  if (clip.kind === 'effect') {
    patch.phaseOffsetSec = Math.max(0, (clip.phaseOffsetSec ?? 0) + delta)
  }
  if (clip.keyframes && delta > 0) {
    patch.keyframes = shiftKeyframeMap(clip.keyframes, delta)
  }
  return patch
}

/**
 * Sets a new duration by moving the right edge.
 *
 * For media clips the slot is derived from the source window, so the edge stops at
 * the end of the footage rather than reserving time with nothing behind it. Set
 * `loop` on the clip to deliberately repeat instead.
 *
 * For an unsplit effect the conceptual length stretches with the edge; a split
 * effect keeps its original timing so the two halves still line up.
 */
export function resizeClipRight(
  clip: Clip,
  newDuration: number,
  limits: SourceLimits = {},
): Partial<Clip> {
  const speed = clip.speed ?? 1
  const requested = Math.max(0.05, newDuration)

  if (clip.kind === 'sequence') {
    const fps = clip.fps ?? 12
    const offset = Math.max(0, Math.floor(clip.sourceTickOffset ?? 0))
    const wanted = Math.max(MIN_SEQUENCE_TICKS, Math.round(requested * fps * speed))
    const total = limits.ticks ?? 0
    const available = total > 0 ? Math.max(0, total - offset) : wanted
    const span = clip.loop ? wanted : clamp(wanted, MIN_SEQUENCE_TICKS, Math.max(MIN_SEQUENCE_TICKS, available))
    return {
      duration: ticksDuration(span, fps, speed),
      sourceTickDuration: span,
      followAsset: false,
    }
  }

  if (clip.kind === 'video' || clip.kind === 'audio') {
    const start = Math.max(0, clip.sourceStartSec ?? 0)
    const wanted = Math.max(MIN_AV_SPAN, requested * speed)
    const total = limits.seconds ?? 0
    const available = total > 0 ? Math.max(0, total - start) : wanted
    const span = clip.loop ? wanted : clamp(wanted, MIN_AV_SPAN, Math.max(MIN_AV_SPAN, available))
    return {
      duration: span / speed,
      sourceSpanSec: span,
      followAsset: false,
    }
  }

  const patch: Partial<Clip> = { duration: requested }
  if (clip.kind === 'effect') {
    const phase = clip.phaseOffsetSec ?? 0
    if (phase === 0) patch.sourceDurationSec = requested
  }
  return patch
}
