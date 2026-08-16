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
import { embeddedAudioKey } from '../media/videoDecoder.ts'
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
  if (clip.kind === 'video') {
    return clip.assetId ? assetRegistry.getAudio(embeddedAudioKey(clip.assetId)) : undefined
  }
  if (clip.soundId) return ensureLibrarySound(clip.soundId)
  return assetRegistry.getAudio(clip.assetId)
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
 * audio is enabled. Both the live scheduler and the offline mixdown walk this, so
 * preview and export cannot drift apart.
 */
export function audibleClips(project: Project): Clip[] {
  const mutedTracks = new Set(project.tracks.filter((t) => t.muted).map((t) => t.id))
  return project.clips.filter((clip) => {
    if (mutedTracks.has(clip.trackId)) return false
    if (clip.kind === 'audio') return true
    return videoAudioActive(project, clip)
  })
}

/**
 * Whether a source should repeat. Looping is now an explicit clip property: the
 * old rule ("the slot is longer than the medium, so loop") turned an accidental
 * drag into a repeating bed nobody asked for.
 */
function shouldLoop(clip: Clip): boolean {
  return clip.loop === true
}

/**
 * Schedules every audio clip that is still ahead of `fromTime`.
 * Call `stopAllAudio` before re-scheduling (on seek or pause).
 */
export function scheduleProject(project: Project, fromTime: number) {
  const c = getAudioContext()
  const now = c.currentTime

  for (const clip of audibleClips(project)) {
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
    // Explicit only: a slot that outgrew its medium plays once and then stops.
    if (shouldLoop(clip)) {
      source.loop = true
      source.loopEnd = buffer.duration
    }
    // Video audio follows the clip's playback rate. Pitch is NOT preserved — there
    // is no time-stretch yet, and pretending otherwise would be the dishonest option.
    if (clip.kind === 'video') source.playbackRate.value = clip.speed ?? 1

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

    const rawOffset = sourceBase + offset * (clip.kind === 'video' ? (clip.speed ?? 1) : 1)
    const sourceOffset = shouldLoop(clip)
      ? Math.min(rawOffset % buffer.duration, Math.max(0, buffer.duration - 0.01))
      : Math.min(rawOffset, Math.max(0, buffer.duration - 0.01))
    // Nothing left of the medium at this point: skip instead of restarting it.
    if (!shouldLoop(clip) && rawOffset >= buffer.duration) continue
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
