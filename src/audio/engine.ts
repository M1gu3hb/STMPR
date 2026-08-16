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
let limiter: DynamicsCompressorNode | null = null
let analyser: AnalyserNode | null = null
let streamDest: MediaStreamAudioDestinationNode | null = null
let activeSources: AudioBufferSourceNode[] = []

export function getAudioContext(): AudioContext {
  if (!ctx) {
    const Ctor = window.AudioContext ?? (window as never as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    ctx = new Ctor()
    master = ctx.createGain()
    master.gain.value = 0.9
    // Clipping protection: a gentle limiter between the master bus and the output,
    // mirrored by the offline mixdown so preview loudness matches the export.
    limiter = ctx.createDynamicsCompressor()
    limiter.threshold.value = -6
    limiter.ratio.value = 12
    limiter.attack.value = 0.002
    limiter.release.value = 0.16
    analyser = ctx.createAnalyser()
    analyser.fftSize = 2048
    master.connect(limiter)
    limiter.connect(analyser)
    analyser.connect(ctx.destination)
  }
  return ctx
}

/** Master level tap for the mix meter. Returns peak 0..1 of the current block. */
export function masterPeak(): number {
  if (!analyser) return 0
  const data = new Float32Array(analyser.fftSize)
  analyser.getFloatTimeDomainData(data)
  let peak = 0
  for (let i = 0; i < data.length; i++) peak = Math.max(peak, Math.abs(data[i]))
  return peak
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

// The mixing rules live in mixGraph.ts and are shared verbatim with the offline
// mixdown; re-exported here so existing importers keep working.
import {
  audibleClips,
  curveIsFlat,
  sampleGainCurve,
  samplePanCurve,
  voiceIntervals,
} from './mixGraph.ts'
import { processVoiceBuffer, processedVoicePeek, voiceFxSignature } from './voiceFx.ts'
export { audibleClips, videoAudioActive } from './mixGraph.ts'

/**
 * Whether a source should repeat. Looping is an explicit clip property: the old
 * rule ("the slot is longer than the medium, so loop") turned an accidental drag
 * into a repeating bed nobody asked for.
 */
function shouldLoop(clip: Clip): boolean {
  return clip.loop === true
}

/**
 * Schedules every audio clip that is still ahead of `fromTime`.
 * Call `stopAllAudio` before re-scheduling (on seek or pause).
 *
 * Gain and pan are sampled from the shared mixGraph curves (volume/pan keyframes,
 * fades, track gain/pan, ducking) so live playback and the offline mixdown are the
 * same arithmetic. Voice FX chains are pre-rendered into processed buffers.
 */
export function scheduleProject(project: Project, fromTime: number) {
  const c = getAudioContext()
  const now = c.currentTime
  const intervals = voiceIntervals(project)

  for (const clip of audibleClips(project)) {
    const end = clip.start + clip.duration
    if (end <= fromTime) continue

    const rawBuffer = bufferForClip(clip)
    if (!rawBuffer) continue

    const offset = Math.max(0, fromTime - clip.start)
    const playDuration = clip.duration - offset
    if (playDuration <= 0.01) continue

    const startAt = now + Math.max(0, clip.start - fromTime)
    // Split/trim semantics: the clip plays its source from sourceStartSec onward.
    const sourceBase = Math.max(0, clip.sourceStartSec ?? 0)

    // Voice FX: use the processed buffer when it is already rendered; kick the
    // render off otherwise and re-schedule when it lands (playback keeps going
    // with the dry signal rather than stalling).
    let buffer = rawBuffer
    if (clip.kind === 'audio' && clip.voiceFx?.enabled) {
      const cacheKey = clip.soundId ? `snd:${clip.soundId}` : (clip.assetId ?? clip.id)
      const processed = peekProcessedVoice(rawBuffer, clip.voiceFx, cacheKey)
      if (processed) buffer = processed
    }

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

    const window = { playOffset: offset, playDuration }
    const gain = c.createGain()
    const gainCurve = sampleGainCurve(project, clip, window, intervals)
    if (curveIsFlat(gainCurve)) {
      gain.gain.setValueAtTime(gainCurve[0], startAt)
    } else {
      gain.gain.setValueCurveAtTime(gainCurve, startAt, playDuration)
    }

    const panner = c.createStereoPanner()
    const panCurve = samplePanCurve(project, clip, window)
    if (curveIsFlat(panCurve)) {
      panner.pan.setValueAtTime(panCurve[0], startAt)
    } else {
      panner.pan.setValueCurveAtTime(panCurve, startAt, playDuration)
    }

    source.connect(gain)
    gain.connect(panner)
    panner.connect(getMaster())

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

// Processed-voice lookup that never blocks the scheduler: returns the cached
// buffer if the render finished, otherwise starts it and notifies when done.
const voiceRenders = new Set<string>()
type VoiceReadyListener = () => void
const voiceReadyListeners = new Set<VoiceReadyListener>()

export function onVoiceFxReady(listener: VoiceReadyListener): () => void {
  voiceReadyListeners.add(listener)
  return () => {
    voiceReadyListeners.delete(listener)
  }
}

function peekProcessedVoice(
  buffer: AudioBuffer,
  fx: NonNullable<Clip['voiceFx']>,
  cacheKey: string,
): AudioBuffer | null {
  const key = `${cacheKey}|${voiceFxSignature(fx)}`
  const hit = processedVoicePeek(key)
  if (hit) return hit
  if (!voiceRenders.has(key)) {
    voiceRenders.add(key)
    void processVoiceBuffer(buffer, fx, cacheKey)
      .then(() => {
        voiceReadyListeners.forEach((l) => l())
      })
      .finally(() => voiceRenders.delete(key))
  }
  return null
}

/** Awaitable variant used by the offline mixdown and the WAV export. */
export async function processedBufferForClip(clip: Clip): Promise<AudioBuffer | undefined> {
  const raw = bufferForClip(clip)
  if (!raw) return undefined
  if (clip.kind === 'audio' && clip.voiceFx?.enabled) {
    const cacheKey = clip.soundId ? `snd:${clip.soundId}` : (clip.assetId ?? clip.id)
    return processVoiceBuffer(raw, clip.voiceFx, cacheKey)
  }
  return raw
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
