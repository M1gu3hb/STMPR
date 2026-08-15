/**
 * Web Audio playback engine.
 *
 * Audio is scheduled ahead of time against the AudioContext clock rather than driven
 * from the animation frame, so sound stays locked to the timeline even if rendering
 * hitches. Everything routes through a master gain that also feeds the export
 * capture node, which is how exported video keeps its audio.
 */

import type { Clip, Project } from '../state/types.ts'
import { assetRegistry, computePeaks } from '../media/assetRegistry.ts'
import { SOUNDS_BY_ID } from './library.ts'

let ctx: AudioContext | null = null
let master: GainNode | null = null
let streamDest: MediaStreamAudioDestinationNode | null = null
let activeSources: AudioBufferSourceNode[] = []

export function getAudioContext(): AudioContext {
  if (!ctx) {
    const Ctor = window.AudioContext ?? (window as never as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    ctx = new Ctor()
    master = ctx.createGain()
    master.gain.value = 0.9
    master.connect(ctx.destination)
  }
  return ctx
}

function getMaster(): GainNode {
  getAudioContext()
  return master!
}

/** Browsers start the context suspended until a user gesture. */
export async function resumeAudio(): Promise<void> {
  const c = getAudioContext()
  if (c.state === 'suspended') {
    try {
      await c.resume()
    } catch {
      /* ignore — playback simply stays silent */
    }
  }
}

/** Registry key for whatever audio a clip refers to. */
export function audioKeyForClip(clip: Clip): string | undefined {
  if (clip.soundId) return `snd:${clip.soundId}`
  return clip.assetId
}

/**
 * Generates (once) and caches a library sound. Synthesis is fast enough to do
 * lazily on first use, which keeps startup free of audio work.
 */
export function ensureLibrarySound(soundId: string): AudioBuffer | undefined {
  const key = `snd:${soundId}`
  const existing = assetRegistry.getAudio(key)
  if (existing) return existing

  const def = SOUNDS_BY_ID[soundId]
  if (!def) return undefined

  const c = getAudioContext()
  const length = Math.max(1, Math.floor(def.duration * c.sampleRate))
  const buffer = c.createBuffer(1, length, c.sampleRate)
  const data = buffer.getChannelData(0)
  def.synth(data, c.sampleRate)

  // Normalise so every sound sits at a comparable level.
  let peak = 0
  for (let i = 0; i < data.length; i++) peak = Math.max(peak, Math.abs(data[i]))
  if (peak > 0.001) {
    const gain = 0.92 / peak
    for (let i = 0; i < data.length; i++) data[i] *= gain
  }

  assetRegistry.setAudio(key, buffer, computePeaks(buffer))
  return buffer
}

function bufferForClip(clip: Clip): AudioBuffer | undefined {
  if (clip.soundId) return ensureLibrarySound(clip.soundId)
  return assetRegistry.getAudio(clip.assetId)
}

/**
 * Schedules every audio clip that is still ahead of `fromTime`.
 * Call `stopAllAudio` before re-scheduling (on seek or pause).
 */
export function scheduleProject(project: Project, fromTime: number) {
  const c = getAudioContext()
  const now = c.currentTime
  const mutedTracks = new Set(project.tracks.filter((t) => t.muted).map((t) => t.id))

  for (const clip of project.clips) {
    if (clip.kind !== 'audio') continue
    if (mutedTracks.has(clip.trackId)) continue

    const end = clip.start + clip.duration
    if (end <= fromTime) continue

    const buffer = bufferForClip(clip)
    if (!buffer) continue

    const offset = Math.max(0, fromTime - clip.start)
    const playDuration = clip.duration - offset
    if (playDuration <= 0.01) continue

    const startAt = now + Math.max(0, clip.start - fromTime)
    const volume = clip.volume ?? 1
    const fadeIn = clip.fadeIn ?? 0
    const fadeOut = clip.fadeOut ?? 0
    // Split/trim semantics: the clip plays its source from sourceStartSec onward.
    const sourceBase = Math.max(0, clip.sourceStartSec ?? 0)

    const source = c.createBufferSource()
    source.buffer = buffer
    // Loop short beds (ambience, music) to fill a longer clip.
    if (sourceBase + clip.duration > buffer.duration + 0.01) {
      source.loop = true
      source.loopEnd = buffer.duration
    }

    const gain = c.createGain()

    // Fade in — if we resumed mid-fade, start partway up the ramp.
    if (fadeIn > 0 && offset < fadeIn) {
      gain.gain.setValueAtTime(volume * (offset / fadeIn), startAt)
      gain.gain.linearRampToValueAtTime(volume, startAt + (fadeIn - offset))
    } else {
      gain.gain.setValueAtTime(volume, startAt)
    }

    // Fade out over the tail of the clip.
    if (fadeOut > 0) {
      const fadeStart = startAt + Math.max(0, playDuration - fadeOut)
      gain.gain.setValueAtTime(gain.gain.value, fadeStart)
      gain.gain.linearRampToValueAtTime(0.0001, startAt + playDuration)
    }

    source.connect(gain)
    gain.connect(getMaster())

    const sourceOffset = Math.min(
      (sourceBase + offset) % buffer.duration,
      Math.max(0, buffer.duration - 0.01),
    )
    try {
      source.start(startAt, sourceOffset, playDuration)
    } catch {
      continue
    }
    source.onended = () => {
      activeSources = activeSources.filter((s) => s !== source)
    }
    activeSources.push(source)
  }
}

export function stopAllAudio() {
  for (const source of activeSources) {
    try {
      source.stop()
    } catch {
      /* already stopped */
    }
  }
  activeSources = []
}

/** One-shot preview used by the ▶ button on sound cards. */
export function previewSound(soundId: string) {
  void resumeAudio()
  const buffer = ensureLibrarySound(soundId)
  if (!buffer) return
  const c = getAudioContext()
  const source = c.createBufferSource()
  source.buffer = buffer
  const gain = c.createGain()
  gain.gain.value = 0.9
  source.connect(gain)
  gain.connect(getMaster())
  // Keep previews short so long ambience beds do not run on.
  source.start(0, 0, Math.min(buffer.duration, 3))
}

/** Audio tap for the exporter's MediaRecorder. */
export function getExportStream(): MediaStream {
  const c = getAudioContext()
  if (!streamDest) {
    streamDest = c.createMediaStreamDestination()
    getMaster().connect(streamDest)
  }
  return streamDest.stream
}

/** Waveform peaks for timeline rendering, generating the sound if needed. */
export function peaksForClip(clip: Clip): Float32Array | undefined {
  if (clip.soundId) {
    const key = `snd:${clip.soundId}`
    if (!assetRegistry.getPeaks(key)) ensureLibrarySound(clip.soundId)
    return assetRegistry.getPeaks(key)
  }
  return assetRegistry.getPeaks(clip.assetId)
}

export function soundDuration(clip: Clip): number {
  if (clip.soundId) return SOUNDS_BY_ID[clip.soundId]?.duration ?? 1
  return assetRegistry.getAudio(clip.assetId)?.duration ?? 1
}
