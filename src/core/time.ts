/**
 * Pure timing and layout math.
 *
 * This module deliberately has no imports: it holds the arithmetic that is easy to get
 * subtly wrong (frame indexing, timecode rounding, snapping, clip packing) and keeps it
 * testable without a DOM.
 */

/** Formats seconds as HH:MM:SS.ff, where ff counts frames at `fps`. */
export function formatTimecode(seconds: number, fps: number): string {
  const safeFps = fps > 0 ? fps : 12
  const safe = Math.max(0, seconds)
  const totalFrames = Math.round(safe * safeFps)
  const frames = totalFrames % safeFps
  const totalSeconds = Math.floor(totalFrames / safeFps)
  const s = totalSeconds % 60
  const m = Math.floor(totalSeconds / 60) % 60
  const h = Math.floor(totalSeconds / 3600)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(frames)}`
}

/** Which still of a stop-motion sequence is showing `localTime` seconds in. */
export function frameIndexAt(localTime: number, fps: number, speed = 1): number {
  return Math.floor(Math.max(0, localTime) * fps * speed)
}

/** How long `frameCount` stills last at a given rate and speed. */
export function sequenceDuration(frameCount: number, fps: number, speed = 1): number {
  if (frameCount <= 0 || fps <= 0 || speed <= 0) return 0
  return frameCount / (fps * speed)
}

export interface Interval {
  start: number
  duration: number
}

/**
 * Snaps `candidate` (the head of a clip of length `duration`) to the nearest target,
 * considering both the clip's head and its tail. Returns `candidate` when nothing is
 * within `threshold`.
 */
export function snapTime(
  candidate: number,
  duration: number,
  targets: number[],
  threshold: number,
): number {
  let best = candidate
  let bestDelta = threshold
  for (const target of targets) {
    const headDelta = Math.abs(candidate - target)
    if (headDelta < bestDelta) {
      bestDelta = headDelta
      best = target
    }
    const tailDelta = Math.abs(candidate + duration - target)
    if (tailDelta < bestDelta) {
      bestDelta = tailDelta
      best = target - duration
    }
  }
  return Math.max(0, best)
}

/**
 * First start time at or after `from` where a clip of `duration` does not overlap any
 * of `occupied`. Used when dropping several assets in a row.
 */
export function findFreeStart(occupied: Interval[], from: number, duration: number): number {
  const sorted = [...occupied].sort((a, b) => a.start - b.start)
  let start = Math.max(0, from)
  for (const interval of sorted) {
    const end = interval.start + interval.duration
    // Overlap test: push past this clip and re-check the rest.
    if (start < end && start + duration > interval.start) {
      start = end
    }
  }
  return start
}

/** Chooses a ruler tick spacing that keeps labels from colliding. */
export function tickStep(pixelsPerSecond: number, minLabelPixels = 62): number {
  const candidates = [0.25, 0.5, 1, 2, 5, 10, 15, 30, 60]
  return candidates.find((step) => step * pixelsPerSecond >= minLabelPixels) ?? 120
}

// ---------------------------------------------------------------------------
// Frame items and source-offset semantics
// ---------------------------------------------------------------------------

/**
 * A "tick" is one slot of the sequence timebase: a frame item with hold 3 occupies
 * three ticks. All sequence timing (duration, split, trim, playback lookup) is done
 * in ticks so that holds, splits and speed changes compose correctly.
 */
export interface FrameLike {
  hold: number
  enabled: boolean
}

/** Total ticks of a sequence — disabled frames contribute nothing. */
export function totalTicks(frames: readonly FrameLike[]): number {
  let sum = 0
  for (const f of frames) {
    if (f.enabled) sum += Math.max(1, Math.floor(f.hold))
  }
  return sum
}

/**
 * Index (into `frames`) of the item showing at `tick`, honouring holds and skipping
 * disabled frames. Returns -1 for an empty/fully-disabled sequence; clamps past-end
 * ticks to the last enabled frame, matching how a clip freezes on its final frame.
 */
export function frameIndexAtTick(frames: readonly FrameLike[], tick: number): number {
  let acc = 0
  let lastEnabled = -1
  const t = Math.max(0, Math.floor(tick))
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i]
    if (!f.enabled) continue
    lastEnabled = i
    acc += Math.max(1, Math.floor(f.hold))
    if (t < acc) return i
  }
  return lastEnabled
}

/** Which tick a sequence clip shows at `localTime`, including its source offset. */
export function clipTickAt(
  localTime: number,
  fps: number,
  speed: number,
  sourceTickOffset: number,
): number {
  return frameIndexAt(localTime, fps, speed) + Math.max(0, Math.floor(sourceTickOffset))
}

/** Duration in seconds of `ticks` at a rate — the holds-aware sequenceDuration. */
export function ticksDuration(ticks: number, fps: number, speed = 1): number {
  if (ticks <= 0 || fps <= 0 || speed <= 0) return 0
  return ticks / (fps * speed)
}

/**
 * Splits a clip's source mapping at `atLocalSec` (seconds from the clip's start).
 * Returns the source-offset fields for the right-hand clip so that it continues
 * exactly where the left half stops, for every clip kind.
 */
export function splitSourceOffsets(
  clip: {
    kind: string
    fps?: number
    speed?: number
    sourceTickOffset?: number
    sourceStartSec?: number
    phaseOffsetSec?: number
  },
  atLocalSec: number,
): { sourceTickOffset?: number; sourceStartSec?: number; phaseOffsetSec?: number } {
  const speed = clip.speed ?? 1
  if (clip.kind === 'sequence') {
    return {
      sourceTickOffset:
        (clip.sourceTickOffset ?? 0) + frameIndexAt(atLocalSec, clip.fps ?? 12, speed),
    }
  }
  if (clip.kind === 'video' || clip.kind === 'audio') {
    return { sourceStartSec: (clip.sourceStartSec ?? 0) + atLocalSec * speed }
  }
  if (clip.kind === 'effect') {
    return { phaseOffsetSec: (clip.phaseOffsetSec ?? 0) + atLocalSec }
  }
  return {}
}
