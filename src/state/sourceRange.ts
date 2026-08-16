/**
 * Source ranges: which part of a medium a clip actually shows.
 *
 * The bug this module exists to kill: `updateFrames()` re-timed every clip that
 * used an asset to `duration = ticks - sourceTickOffset`, i.e. "from my offset to
 * the end of the asset". After a split that is wrong for both halves — the left one
 * grows past the cut and the right one grows past the end — so editing a hold made
 * split clips overlap. Trim had the same hole in the other direction: nothing
 * stopped a right-edge drag from claiming source that does not exist.
 *
 * The fix is to make the range explicit and to say out loud when a clip is *meant*
 * to follow its asset:
 *
 *   followAsset === true   → offset stays 0, span = everything the asset has.
 *                            Adding photos or lengthening a hold extends the clip.
 *   followAsset === false  → (offset, span) are pinned. Frame edits clamp them into
 *                            what still exists; they never expand them.
 *
 * Sequences measure in **ticks** (hold-expanded frames), video and audio in
 * **seconds of source**. Both go through the same three rules:
 *
 *   1. offset is clamped into [0, available]
 *   2. span is clamped into [minimum, available - offset], unless `loop`
 *   3. timeline duration is derived from the span, never the other way round
 *
 * Everything here is pure so the rules can be tested without a DOM.
 */

import type { Clip } from './types.ts'
import { frameIndexAt, ticksDuration } from '../core/time.ts'

/** A sequence clip always shows at least one tick. */
export const MIN_SEQUENCE_TICKS = 1
/** Shortest video/audio range, in seconds of source. */
export const MIN_AV_SPAN = 0.05

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/**
 * True when the clip still mirrors its whole asset.
 *
 * Legacy projects have neither field; a clip with no explicit span was, by
 * construction, an asset-following clip, so that is what they migrate to.
 */
export function followsAsset(clip: Clip): boolean {
  if (clip.followAsset !== undefined) return clip.followAsset
  return clip.sourceTickDuration === undefined && clip.sourceSpanSec === undefined
}

// --------------------------------------------------------------- sequences

export interface TickRange {
  offset: number
  span: number
}

/**
 * The source window a sequence clip shows, already clamped to what the asset has.
 * `assetTicks` is the hold-expanded, enabled-only tick count.
 */
export function sequenceRange(clip: Clip, assetTicks: number): TickRange {
  const total = Math.max(0, Math.floor(assetTicks))
  if (total === 0) return { offset: 0, span: 0 }

  const offset = clamp(Math.floor(clip.sourceTickOffset ?? 0), 0, total)
  const available = total - offset

  if (followsAsset(clip)) return { offset, span: available }

  const requested = Math.max(0, Math.floor(clip.sourceTickDuration ?? available))
  if (clip.loop) return { offset, span: Math.max(MIN_SEQUENCE_TICKS, requested) }

  // Without an explicit loop we never claim source that is not there.
  const span = clamp(requested, 0, available)
  return { offset, span: available === 0 ? 0 : Math.max(MIN_SEQUENCE_TICKS, span) }
}

/**
 * Re-derives a sequence clip's timing after the asset, fps or speed changed.
 * A clip that follows its asset grows and shrinks with it; a pinned clip keeps its
 * window and is only clamped into what still exists.
 */
export function retimeSequenceClip(clip: Clip, fps: number, assetTicks: number): Clip {
  const range = sequenceRange(clip, assetTicks)
  const speed = clip.speed ?? 1
  const next: Clip = {
    ...clip,
    fps,
    sourceTickOffset: range.offset,
    duration: ticksDuration(range.span, fps, speed),
  }
  if (followsAsset(clip)) {
    next.followAsset = true
    delete next.sourceTickDuration
  } else {
    next.followAsset = false
    next.sourceTickDuration = range.span
  }
  return next
}

/**
 * Source tick shown at `localTime`, honouring offset, speed, the pinned span and
 * `loop`. A non-looping clip freezes on its last in-range tick instead of running
 * into the neighbouring scene's frames.
 */
export function sequenceTickAt(clip: Clip, localTime: number, assetTicks?: number): number {
  const elapsed = frameIndexAt(localTime, clip.fps ?? 12, clip.speed ?? 1)
  const offset = Math.max(0, Math.floor(clip.sourceTickOffset ?? 0))

  if (assetTicks === undefined) return elapsed + offset

  const range = sequenceRange(clip, assetTicks)
  if (range.span <= 0) return range.offset
  if (clip.loop) return range.offset + (elapsed % range.span)
  return range.offset + Math.min(elapsed, range.span - 1)
}

/**
 * Ranges for both halves of a split at `atLocalSec`. The two spans add up to the
 * original one exactly, which is what keeps a split-then-rejoined clip identical.
 */
export function splitSequenceRange(
  clip: Clip,
  atLocalSec: number,
  assetTicks: number,
): { left: Partial<Clip>; right: Partial<Clip> } {
  const range = sequenceRange(clip, assetTicks)
  const consumed = clamp(
    frameIndexAt(atLocalSec, clip.fps ?? 12, clip.speed ?? 1),
    MIN_SEQUENCE_TICKS,
    Math.max(MIN_SEQUENCE_TICKS, range.span - MIN_SEQUENCE_TICKS),
  )
  return {
    left: {
      followAsset: false,
      sourceTickOffset: range.offset,
      sourceTickDuration: consumed,
    },
    right: {
      followAsset: false,
      sourceTickOffset: range.offset + consumed,
      sourceTickDuration: range.span - consumed,
    },
  }
}

// --------------------------------------------------------------- video / audio

export interface SecondsRange {
  start: number
  span: number
}

/**
 * The source window a video/audio clip consumes.
 * `assetDuration <= 0` means "no measurable source" (synthesised sounds), in which
 * case the clip's own slot is authoritative and nothing is clamped.
 */
export function avRange(clip: Clip, assetDuration: number): SecondsRange {
  const speed = clip.speed ?? 1
  const slotSpan = Math.max(MIN_AV_SPAN, clip.duration * speed)

  if (!(assetDuration > 0)) {
    return { start: Math.max(0, clip.sourceStartSec ?? 0), span: clip.sourceSpanSec ?? slotSpan }
  }

  const start = clamp(clip.sourceStartSec ?? 0, 0, assetDuration)
  const available = assetDuration - start

  if (followsAsset(clip)) return { start, span: available }

  const requested = Math.max(0, clip.sourceSpanSec ?? slotSpan)
  if (clip.loop) return { start, span: Math.max(MIN_AV_SPAN, requested) }
  return { start, span: clamp(requested, 0, available) }
}

/** Re-derives a video/audio clip's timing from its (clamped) source window. */
export function retimeAvClip(clip: Clip, assetDuration: number): Clip {
  const range = avRange(clip, assetDuration)
  const speed = clip.speed ?? 1
  const next: Clip = {
    ...clip,
    sourceStartSec: range.start,
    duration: Math.max(0, range.span / speed),
  }
  if (followsAsset(clip)) {
    next.followAsset = true
    delete next.sourceSpanSec
  } else {
    next.followAsset = false
    next.sourceSpanSec = range.span
  }
  return next
}

/** Source second shown at `localTime`, honouring the pinned span and `loop`. */
export function avSourceTime(clip: Clip, localTime: number, assetDuration?: number): number {
  const speed = clip.speed ?? 1
  const elapsed = Math.max(0, localTime) * speed
  const start = Math.max(0, clip.sourceStartSec ?? 0)

  if (assetDuration === undefined) return start + elapsed

  const range = avRange(clip, assetDuration)
  if (range.span <= 0) return range.start
  if (clip.loop) return range.start + (elapsed % range.span)
  return range.start + Math.min(elapsed, range.span)
}

/** Ranges for both halves of a video/audio split; the spans add up exactly. */
export function splitAvRange(
  clip: Clip,
  atLocalSec: number,
  assetDuration: number,
): { left: Partial<Clip>; right: Partial<Clip> } {
  const range = avRange(clip, assetDuration)
  const speed = clip.speed ?? 1
  const consumed = clamp(
    atLocalSec * speed,
    MIN_AV_SPAN,
    Math.max(MIN_AV_SPAN, range.span - MIN_AV_SPAN),
  )
  return {
    left: { followAsset: false, sourceStartSec: range.start, sourceSpanSec: consumed },
    right: {
      followAsset: false,
      sourceStartSec: range.start + consumed,
      sourceSpanSec: range.span - consumed,
    },
  }
}
