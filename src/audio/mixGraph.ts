/**
 * Shared mixing math — the single source of truth for how loud a clip is and where
 * it sits in the stereo field at any instant. Live playback and the offline
 * mixdown both sample these curves into `setValueCurveAtTime`, so what you hear in
 * preview is what the exported file contains.
 *
 * The final gain of a clip at project time `t` is the product of:
 *   clip volume (static or keyframed) × fade-in/out ramps × track gain ×
 *   ducking (music dips while voice plays)
 */

import type { Clip, Project, Track } from '../state/types.ts'
import { evaluateKeyframes } from '../state/keyframes.ts'
import { trackActive } from '../state/store.ts'

/** Samples per second of automation curves. 200 Hz ≈ 5 ms resolution. */
const CURVE_RATE = 200

export function trackOf(project: Project, clip: Clip): Track | undefined {
  return project.tracks.find((t) => t.id === clip.trackId)
}

/**
 * True when a video clip should contribute its container's own audio track.
 * Undefined means "yes if the file has one", so importing footage with sound does
 * not silently drop it; the inspector writes an explicit false to mute it.
 */
export function videoAudioActive(project: Project, clip: Clip): boolean {
  if (clip.kind !== 'video' || !clip.assetId) return false
  if (clip.videoAudioEnabled === false) return false
  const asset = project.assets.find((a) => a.id === clip.assetId)
  return Boolean(asset?.hasEmbeddedAudio)
}

/**
 * Every clip that makes sound: the audio track plus video clips whose embedded
 * audio is enabled. Honours mute and solo per track.
 */
export function audibleClips(project: Project): Clip[] {
  return project.clips.filter((clip) => {
    const track = trackOf(project, clip)
    if (track && !trackActive(project, track)) return false
    if (clip.kind === 'audio') return true
    return videoAudioActive(project, clip)
  })
}

/** Time ranges (project seconds) during which any voice-role clip is audible. */
export function voiceIntervals(project: Project): { start: number; end: number }[] {
  const intervals: { start: number; end: number }[] = []
  for (const clip of audibleClips(project)) {
    const track = trackOf(project, clip)
    if (track?.audioRole !== 'voice') continue
    intervals.push({ start: clip.start, end: clip.start + clip.duration })
  }
  return intervals.sort((a, b) => a.start - b.start)
}

/** How far music dips under voice, and how fast the dip ramps. */
export const DUCK_LEVEL = 0.3
export const DUCK_RAMP_SEC = 0.18

/**
 * Ducking multiplier at project time `t` for a clip. 1 when the clip's track does
 * not duck; ramps towards {@link DUCK_LEVEL} around every voice interval.
 */
export function duckingFactor(
  intervals: { start: number; end: number }[],
  track: Track | undefined,
  t: number,
): number {
  if (!track?.duckUnderVoice || intervals.length === 0) return 1
  let factor = 1
  for (const { start, end } of intervals) {
    if (t >= start - DUCK_RAMP_SEC && t <= end + DUCK_RAMP_SEC) {
      let dip = DUCK_LEVEL
      // Ramp in and out at the edges.
      if (t < start) dip = 1 - (1 - DUCK_LEVEL) * ((t - (start - DUCK_RAMP_SEC)) / DUCK_RAMP_SEC)
      else if (t > end) dip = DUCK_LEVEL + (1 - DUCK_LEVEL) * ((t - end) / DUCK_RAMP_SEC)
      factor = Math.min(factor, Math.max(DUCK_LEVEL, dip))
    }
  }
  return factor
}

export interface ClipPlayWindow {
  /** Seconds into the clip where playback starts (0 unless resuming mid-clip). */
  playOffset: number
  /** Seconds of clip time that will actually play. */
  playDuration: number
}

/**
 * Samples the complete gain envelope of a clip over its play window.
 * Returned values are absolute gains ready for `setValueCurveAtTime`.
 */
export function sampleGainCurve(
  project: Project,
  clip: Clip,
  window: ClipPlayWindow,
  intervals: { start: number; end: number }[],
): Float32Array {
  const track = trackOf(project, clip)
  const trackGain = Math.max(0, track?.gain ?? 1)
  const baseVolume = clip.volume ?? 1
  const fadeIn = clip.fadeIn ?? 0
  const fadeOut = clip.fadeOut ?? 0

  const samples = Math.max(2, Math.ceil(window.playDuration * CURVE_RATE))
  const curve = new Float32Array(samples)

  for (let i = 0; i < samples; i++) {
    const local = window.playOffset + (i / (samples - 1)) * window.playDuration
    const projectTime = clip.start + local

    let gain = evaluateKeyframes(clip.keyframes?.volume, local, baseVolume)

    if (fadeIn > 0 && local < fadeIn) gain *= local / fadeIn
    if (fadeOut > 0) {
      const untilEnd = clip.duration - local
      if (untilEnd < fadeOut) gain *= Math.max(0, untilEnd / fadeOut)
    }

    gain *= trackGain
    gain *= duckingFactor(intervals, track, projectTime)

    curve[i] = Math.max(0.0001, gain)
  }
  return curve
}

/** Samples the stereo-pan envelope (clip pan keyframes + static + track pan). */
export function samplePanCurve(
  project: Project,
  clip: Clip,
  window: ClipPlayWindow,
): Float32Array {
  const track = trackOf(project, clip)
  const trackPan = Math.max(-1, Math.min(1, track?.pan ?? 0))
  const basePan = clip.pan ?? 0

  const samples = Math.max(2, Math.ceil(window.playDuration * CURVE_RATE))
  const curve = new Float32Array(samples)
  for (let i = 0; i < samples; i++) {
    const local = window.playOffset + (i / (samples - 1)) * window.playDuration
    const pan = evaluateKeyframes(clip.keyframes?.pan, local, basePan)
    curve[i] = Math.max(-1, Math.min(1, pan + trackPan))
  }
  return curve
}

/** True when any sample of the curve differs from the first — else a constant works. */
export function curveIsFlat(curve: Float32Array): boolean {
  for (let i = 1; i < curve.length; i++) {
    if (Math.abs(curve[i] - curve[0]) > 1e-4) return false
  }
  return true
}
