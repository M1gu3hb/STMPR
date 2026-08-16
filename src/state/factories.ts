/**
 * Clip constructors. Every place that creates a clip — the media bin, the effects
 * library, the sound cards, scene presets, the demo project — goes through here, so
 * defaults stay consistent and adding a field to a clip means editing one file.
 */

import type { Clip, Transform } from './types.ts'
import { uid } from './store.ts'
import { getEffect } from '../effects/catalog.ts'
import { SOUNDS_BY_ID } from '../audio/library.ts'
import { TEXT_PRESETS_BY_ID } from '../text/presets.ts'
import { DEFAULT_CHROMA } from '../ai-tools/chromaKey.ts'
import { ticksDuration } from '../core/time.ts'

export const DEFAULT_TRANSFORM: Transform = {
  x: 0,
  y: 0,
  scale: 1,
  rotation: 0,
  opacity: 1,
}

export function makeSequenceClip(options: {
  assetId: string
  trackId: string
  start: number
  fps: number
  /** Ticks (hold-expanded frames), not raw frame count. */
  ticks: number
  name: string
  speed?: number
}): Clip {
  const speed = options.speed ?? 1
  return {
    id: uid('clip'),
    trackId: options.trackId,
    kind: 'sequence',
    name: options.name,
    start: options.start,
    duration: ticksDuration(options.ticks, options.fps, speed),
    sourceTickOffset: 0,
    // A brand-new clip tracks its whole asset: importing more photos or changing a
    // hold should lengthen it. Split and trim pin the range and clear this.
    followAsset: true,
    loop: false,
    assetId: options.assetId,
    fps: options.fps,
    speed,
    transform: { ...DEFAULT_TRANSFORM },
    chroma: { ...DEFAULT_CHROMA },
  }
}

export function makeImageClip(options: {
  assetId: string
  trackId: string
  start: number
  name: string
  duration?: number
}): Clip {
  return {
    id: uid('clip'),
    trackId: options.trackId,
    kind: 'image',
    name: options.name,
    start: options.start,
    duration: options.duration ?? 2,
    assetId: options.assetId,
    transform: { ...DEFAULT_TRANSFORM },
    chroma: { ...DEFAULT_CHROMA },
  }
}

export function makeVideoClip(options: {
  assetId: string
  trackId: string
  start: number
  name: string
  duration: number
}): Clip {
  return {
    id: uid('clip'),
    trackId: options.trackId,
    kind: 'video',
    name: options.name,
    start: options.start,
    duration: options.duration,
    sourceStartSec: 0,
    followAsset: true,
    loop: false,
    assetId: options.assetId,
    speed: 1,
    transform: { ...DEFAULT_TRANSFORM },
    chroma: { ...DEFAULT_CHROMA },
  }
}

export function makeEffectClip(
  effectId: string,
  trackId: string,
  start: number,
  overrides: Partial<Clip> = {},
): Clip {
  const def = getEffect(effectId)
  const duration = overrides.duration ?? def?.defaultDuration ?? 1
  return {
    id: uid('clip'),
    trackId,
    kind: 'effect',
    name: def?.name ?? effectId,
    start,
    duration,
    phaseOffsetSec: 0,
    sourceDurationSec: duration,
    effectId,
    // Per-clip seed, persisted with the project. Two "impact" clips must not
    // render the identical debris pattern just because they share an effect id;
    // split copies the seed so both halves stay one continuous animation.
    effectSeed: Math.floor(Math.random() * 0x7fffffff),
    params: { ...(def?.defaults ?? { intensity: 0.6, size: 0.5, color: '#5b8cff', x: 0.5, y: 0.5 }) },
    ...overrides,
    ...(overrides.duration !== undefined ? { sourceDurationSec: overrides.duration } : {}),
  }
}

export function makeAudioClip(
  soundId: string,
  trackId: string,
  start: number,
  overrides: Partial<Clip> = {},
): Clip {
  const def = SOUNDS_BY_ID[soundId]
  return {
    id: uid('clip'),
    trackId,
    kind: 'audio',
    name: def?.name ?? soundId,
    start,
    duration: def?.duration ?? 1,
    sourceStartSec: 0,
    soundId,
    volume: 1,
    fadeIn: 0,
    fadeOut: 0,
    // Beds are written to repeat; one-shots are not. Looping is stored on the clip
    // so a slot that grows never starts repeating by accident.
    loop: def?.category === 'Música' || def?.category === 'Ambiente',
    ...overrides,
  }
}

export function makeTextClip(
  presetId: string,
  content: string,
  trackId: string,
  start: number,
  overrides: Partial<Clip> = {},
): Clip {
  const preset = TEXT_PRESETS_BY_ID[presetId] ?? TEXT_PRESETS_BY_ID.title
  return {
    id: uid('clip'),
    trackId,
    kind: 'text',
    name: content.slice(0, 24) || preset.label,
    start,
    duration: 2.5,
    text: preset.build(content),
    ...overrides,
  }
}
