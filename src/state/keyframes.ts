/**
 * Keyframes — pure math, serialisable data.
 *
 * A keyframe list is a sorted array of `{ t, v, e }` where `t` is **seconds local
 * to the clip** (not project time, so moving a clip never rewrites its animation),
 * `v` is the value and `e` is the easing *into the next keyframe*.
 *
 * Rules the editor relies on:
 *  - before the first keyframe the value is the first keyframe's value
 *  - after the last keyframe the value holds (no extrapolation)
 *  - `hold` easing keeps the current value until the next keyframe
 *  - split bakes the boundary value into both halves so nothing jumps at the cut
 *  - a left trim shifts every `t` by the trimmed amount and re-bakes the new edge
 */

import type { Clip } from './types.ts'

export type Easing = 'linear' | 'easeIn' | 'easeOut' | 'easeInOut' | 'hold'

export interface Keyframe {
  /** Seconds from the clip's start. */
  t: number
  v: number
  /** Easing towards the NEXT keyframe. */
  e: Easing
}

/** Animatable properties. Transform, audio and the generic effect parameters. */
export type KeyframeProp =
  | 'x'
  | 'y'
  | 'scale'
  | 'rotation'
  | 'opacity'
  | 'volume'
  | 'pan'
  | 'intensity'
  | 'size'

export type KeyframeMap = Partial<Record<KeyframeProp, Keyframe[]>>

export function easeValue(e: Easing, t: number): number {
  const x = Math.max(0, Math.min(1, t))
  switch (e) {
    case 'hold':
      return 0
    case 'easeIn':
      return x * x
    case 'easeOut':
      return 1 - (1 - x) * (1 - x)
    case 'easeInOut':
      return x < 0.5 ? 2 * x * x : 1 - 2 * (1 - x) * (1 - x)
    default:
      return x
  }
}

/** Sorted-by-time copy; callers keep lists sorted but never rely on it blindly. */
function sorted(kfs: readonly Keyframe[]): Keyframe[] {
  return [...kfs].sort((a, b) => a.t - b.t)
}

/** Value of a keyframe list at `localTime`. `fallback` when the list is empty. */
export function evaluateKeyframes(
  kfs: readonly Keyframe[] | undefined,
  localTime: number,
  fallback: number,
): number {
  if (!kfs || kfs.length === 0) return fallback
  const list = sorted(kfs)
  if (localTime <= list[0].t) return list[0].v
  const last = list[list.length - 1]
  if (localTime >= last.t) return last.v

  for (let i = 0; i < list.length - 1; i++) {
    const a = list[i]
    const b = list[i + 1]
    if (localTime >= a.t && localTime < b.t) {
      const span = b.t - a.t
      const raw = span <= 0 ? 1 : (localTime - a.t) / span
      return a.v + (b.v - a.v) * easeValue(a.e, raw)
    }
  }
  return last.v
}

/** Convenience: evaluates a clip property, falling back to the static value. */
export function clipValue(
  clip: Clip,
  prop: KeyframeProp,
  localTime: number,
  fallback: number,
): number {
  return evaluateKeyframes(clip.keyframes?.[prop], localTime, fallback)
}

/** Adds (or replaces, within epsilon) a keyframe. Returns a new sorted list. */
export function upsertKeyframe(
  kfs: readonly Keyframe[] | undefined,
  t: number,
  v: number,
  e: Easing = 'linear',
): Keyframe[] {
  const EPS = 1 / 240
  const rest = (kfs ?? []).filter((k) => Math.abs(k.t - t) > EPS)
  return sorted([...rest, { t: Math.max(0, t), v, e }])
}

export function removeKeyframeAt(kfs: readonly Keyframe[], t: number): Keyframe[] {
  const EPS = 1 / 240
  return kfs.filter((k) => Math.abs(k.t - t) > EPS)
}

/**
 * Splits every keyframe track of a clip at `atSec`. Both halves get the boundary
 * value baked in, so the animation is continuous across the cut, and the right
 * half's times are shifted so `t` stays clip-local.
 */
export function splitKeyframeMap(
  map: KeyframeMap | undefined,
  atSec: number,
  fallbacks: Partial<Record<KeyframeProp, number>> = {},
): { left: KeyframeMap | undefined; right: KeyframeMap | undefined } {
  if (!map) return { left: undefined, right: undefined }
  const left: KeyframeMap = {}
  const right: KeyframeMap = {}
  let any = false

  for (const key of Object.keys(map) as KeyframeProp[]) {
    const kfs = map[key]
    if (!kfs || kfs.length === 0) continue
    any = true
    const boundary = evaluateKeyframes(kfs, atSec, fallbacks[key] ?? kfs[0]?.v ?? 0)

    const leftKfs = sorted(kfs).filter((k) => k.t < atSec)
    left[key] = upsertKeyframe(leftKfs, atSec, boundary)

    const rightKfs = sorted(kfs)
      .filter((k) => k.t > atSec)
      .map((k) => ({ ...k, t: k.t - atSec }))
    right[key] = upsertKeyframe(rightKfs, 0, boundary)
  }

  return any ? { left, right } : { left: undefined, right: undefined }
}

/**
 * Shifts a keyframe map after a left trim of `deltaSec` (positive = content cut
 * from the head). The new edge value is baked at t=0 so the look does not jump.
 */
export function shiftKeyframeMap(
  map: KeyframeMap | undefined,
  deltaSec: number,
): KeyframeMap | undefined {
  if (!map || deltaSec === 0) return map
  const out: KeyframeMap = {}
  for (const key of Object.keys(map) as KeyframeProp[]) {
    const kfs = map[key]
    if (!kfs || kfs.length === 0) continue
    const boundary = evaluateKeyframes(kfs, deltaSec, kfs[0]?.v ?? 0)
    const moved = sorted(kfs)
      .map((k) => ({ ...k, t: k.t - deltaSec }))
      .filter((k) => k.t > 0)
    out[key] = upsertKeyframe(moved, 0, boundary)
  }
  return out
}
