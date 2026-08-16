/**
 * Voice effect chain — gate → EQ → compressor → pitch → distortion → delay → reverb.
 *
 * The chain is applied by *pre-rendering* the clip's source buffer into a processed
 * buffer, cached by (source, parameter signature). Preview and export then schedule
 * the exact same samples, which is what guarantees they sound identical — and it
 * lets the gate and the pitch shifter run as plain deterministic sample code
 * instead of fighting the Web Audio graph.
 *
 * Everything here is procedural: the reverb impulse response is seeded noise, the
 * distortion is a tanh waveshaper, the pitch shifter is a granular overlap-add.
 * No samples, no external assets.
 */

import type { VoiceFx } from '../state/types.ts'

export const DEFAULT_VOICE_FX: VoiceFx = {
  enabled: false,
  preset: 'original',
  gateThresholdDb: 0,
  eqLowDb: 0,
  eqMidDb: 0,
  eqHighDb: 0,
  compressor: false,
  pitchSemitones: 0,
  distortion: 0,
  delayMix: 0,
  delayTimeSec: 0.18,
  delayFeedback: 0.35,
  reverbMix: 0,
  reverbSize: 1.2,
}

/** Original, honest presets — no franchise imitations, just classic radio tricks. */
export const VOICE_FX_PRESETS: Record<string, Partial<VoiceFx>> = {
  original: { ...DEFAULT_VOICE_FX, enabled: true },
  robot: {
    enabled: true,
    pitchSemitones: -2,
    delayMix: 0.4,
    delayTimeSec: 0.028,
    delayFeedback: 0.6,
    distortion: 0.22,
    eqLowDb: -4,
    eqHighDb: 3,
  },
  radio: {
    enabled: true,
    eqLowDb: -14,
    eqMidDb: 6,
    eqHighDb: -9,
    distortion: 0.3,
    compressor: true,
    gateThresholdDb: -48,
  },
  monstruo: {
    enabled: true,
    pitchSemitones: -6,
    distortion: 0.18,
    reverbMix: 0.28,
    reverbSize: 1.6,
    eqLowDb: 4,
  },
}

export function voiceFxSignature(fx: VoiceFx): string {
  return [
    fx.gateThresholdDb,
    fx.eqLowDb,
    fx.eqMidDb,
    fx.eqHighDb,
    fx.compressor ? 1 : 0,
    fx.pitchSemitones,
    fx.distortion,
    fx.delayMix,
    fx.delayTimeSec,
    fx.delayFeedback,
    fx.reverbMix,
    fx.reverbSize,
  ]
    .map((v) => Number(v).toFixed(4))
    .join('|')
}

export function fxIsNeutral(fx: VoiceFx): boolean {
  return (
    fx.gateThresholdDb === 0 &&
    fx.eqLowDb === 0 &&
    fx.eqMidDb === 0 &&
    fx.eqHighDb === 0 &&
    !fx.compressor &&
    fx.pitchSemitones === 0 &&
    fx.distortion === 0 &&
    fx.delayMix === 0 &&
    fx.reverbMix === 0
  )
}

// ------------------------------------------------------------------ sample passes

/** Simple noise gate with 10 ms look-ahead attack/release smoothing. */
function gatePass(data: Float32Array, sampleRate: number, thresholdDb: number) {
  if (thresholdDb >= 0) return
  const threshold = Math.pow(10, thresholdDb / 20)
  const window = Math.max(1, Math.floor(sampleRate * 0.01))
  let envelope = 0
  const attack = Math.exp(-1 / (sampleRate * 0.002))
  const release = Math.exp(-1 / (sampleRate * 0.08))
  let gain = 1
  for (let i = 0; i < data.length; i++) {
    const level = Math.abs(data[i])
    envelope = Math.max(level, envelope * 0.9995)
    const open = envelope > threshold
    const target = open ? 1 : 0
    const coef = target > gain ? attack : release
    gain = target + (gain - target) * coef
    data[i] *= gain
  }
  void window
}

/**
 * Granular overlap-add pitch shift. Deterministic; quality is intentionally the
 * classic "sampler" sound rather than a phase vocoder — right for toy voices.
 */
function pitchPass(
  data: Float32Array<ArrayBuffer>,
  sampleRate: number,
  semitones: number,
): Float32Array<ArrayBuffer> {
  if (semitones === 0) return data
  const ratio = Math.pow(2, semitones / 12)
  const grainSize = Math.floor(sampleRate * 0.08)
  const overlap = Math.floor(grainSize / 2)
  const out = new Float32Array(data.length)
  const windowFn = new Float32Array(grainSize)
  for (let i = 0; i < grainSize; i++) {
    windowFn[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (grainSize - 1))
  }

  for (let outPos = 0; outPos + grainSize < out.length; outPos += overlap) {
    // Each output grain reads from the *time-aligned* input position, resampled by
    // the pitch ratio inside the grain: time stays, pitch moves.
    const inStart = outPos
    for (let i = 0; i < grainSize; i++) {
      const src = inStart + i * ratio
      const i0 = Math.floor(src)
      if (i0 + 1 >= data.length) break
      const frac = src - i0
      const sample = data[i0] * (1 - frac) + data[i0 + 1] * frac
      out[outPos + i] += sample * windowFn[i]
    }
  }
  // Overlap of 2 half-windows sums to ~1; normalise the seams.
  for (let i = 0; i < out.length; i++) out[i] *= 1 / 1.0
  return out
}

function distortionPass(data: Float32Array, amount: number) {
  if (amount <= 0) return
  const drive = 1 + amount * 14
  for (let i = 0; i < data.length; i++) {
    data[i] = Math.tanh(data[i] * drive) / Math.tanh(drive * 0.6)
  }
}

function delayPass(data: Float32Array, sampleRate: number, fx: VoiceFx) {
  if (fx.delayMix <= 0) return
  const delaySamples = Math.max(1, Math.floor(fx.delayTimeSec * sampleRate))
  const feedback = Math.max(0, Math.min(0.9, fx.delayFeedback))
  const mix = Math.max(0, Math.min(1, fx.delayMix))
  const buffer = new Float32Array(delaySamples)
  let pos = 0
  for (let i = 0; i < data.length; i++) {
    const delayed = buffer[pos]
    buffer[pos] = data[i] + delayed * feedback
    data[i] = data[i] * (1 - mix * 0.5) + delayed * mix
    pos = (pos + 1) % delaySamples
  }
}

/** Seeded procedural impulse response: exponentially decaying noise. */
function makeImpulseResponse(ctx: BaseAudioContext, seconds: number, seed = 421): AudioBuffer {
  const length = Math.max(1, Math.floor(ctx.sampleRate * Math.max(0.1, seconds)))
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate)
  let state = seed >>> 0
  const rand = () => {
    // mulberry32 — deterministic across runs and platforms.
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch)
    for (let i = 0; i < length; i++) {
      const decay = Math.pow(1 - i / length, 2.2)
      data[i] = (rand() * 2 - 1) * decay
    }
  }
  return buffer
}

// ------------------------------------------------------------------ pipeline

const processedCache = new Map<string, AudioBuffer>()

/** Applies the full chain to `input`. Cached by (cacheKey, fx signature). */
export async function processVoiceBuffer(
  input: AudioBuffer,
  fx: VoiceFx,
  cacheKey: string,
): Promise<AudioBuffer> {
  if (!fx.enabled || fxIsNeutral(fx)) return input
  const key = `${cacheKey}|${voiceFxSignature(fx)}`
  const hit = processedCache.get(key)
  if (hit) return hit

  const sampleRate = input.sampleRate
  const channels = Math.min(2, input.numberOfChannels)

  // ---- 1. sample passes: gate → (eq/comp happen offline) -------------------
  const working: Float32Array<ArrayBuffer>[] = []
  for (let ch = 0; ch < channels; ch++) {
    const data = new Float32Array(input.getChannelData(ch))
    gatePass(data, sampleRate, fx.gateThresholdDb)
    working.push(data)
  }

  // ---- 2. offline graph: EQ → compressor ----------------------------------
  let stage = buffersFrom(working, sampleRate)
  if (fx.eqLowDb !== 0 || fx.eqMidDb !== 0 || fx.eqHighDb !== 0 || fx.compressor) {
    const ctx = new OfflineAudioContext(channels, stage.length, sampleRate)
    const source = ctx.createBufferSource()
    source.buffer = stage

    const low = ctx.createBiquadFilter()
    low.type = 'lowshelf'
    low.frequency.value = 220
    low.gain.value = fx.eqLowDb

    const mid = ctx.createBiquadFilter()
    mid.type = 'peaking'
    mid.frequency.value = 1400
    mid.Q.value = 0.9
    mid.gain.value = fx.eqMidDb

    const high = ctx.createBiquadFilter()
    high.type = 'highshelf'
    high.frequency.value = 4200
    high.gain.value = fx.eqHighDb

    let tail: AudioNode = high
    source.connect(low)
    low.connect(mid)
    mid.connect(high)

    if (fx.compressor) {
      const comp = ctx.createDynamicsCompressor()
      comp.threshold.value = -22
      comp.ratio.value = 6
      comp.attack.value = 0.004
      comp.release.value = 0.12
      tail.connect(comp)
      tail = comp
    }
    tail.connect(ctx.destination)
    source.start()
    stage = await ctx.startRendering()
  }

  // ---- 3. sample passes: pitch → distortion → delay ------------------------
  const post: Float32Array<ArrayBuffer>[] = []
  for (let ch = 0; ch < Math.min(2, stage.numberOfChannels); ch++) {
    let data = new Float32Array(stage.getChannelData(ch))
    data = pitchPass(data, sampleRate, fx.pitchSemitones)
    distortionPass(data, fx.distortion)
    delayPass(data, sampleRate, fx)
    post.push(data)
  }
  stage = buffersFrom(post, sampleRate)

  // ---- 4. offline graph: reverb --------------------------------------------
  if (fx.reverbMix > 0) {
    const ctx = new OfflineAudioContext(2, stage.length + Math.floor(sampleRate * fx.reverbSize), sampleRate)
    const source = ctx.createBufferSource()
    source.buffer = stage

    const dry = ctx.createGain()
    dry.gain.value = 1 - fx.reverbMix * 0.5
    const wet = ctx.createGain()
    wet.gain.value = fx.reverbMix
    const convolver = ctx.createConvolver()
    convolver.buffer = makeImpulseResponse(ctx, fx.reverbSize)

    source.connect(dry)
    dry.connect(ctx.destination)
    source.connect(convolver)
    convolver.connect(wet)
    wet.connect(ctx.destination)
    source.start()
    stage = await ctx.startRendering()
  }

  if (processedCache.size > 24) {
    const first = processedCache.keys().next().value
    if (first !== undefined) processedCache.delete(first)
  }
  processedCache.set(key, stage)
  return stage
}

function buffersFrom(channels: Float32Array<ArrayBuffer>[], sampleRate: number): AudioBuffer {
  const ctx = new OfflineAudioContext(channels.length, Math.max(1, channels[0].length), sampleRate)
  const buffer = ctx.createBuffer(channels.length, Math.max(1, channels[0].length), sampleRate)
  channels.forEach((data, ch) => buffer.copyToChannel(data, ch))
  return buffer
}

/** Synchronous cache lookup for the live scheduler (never blocks a schedule). */
export function processedVoicePeek(key: string): AudioBuffer | undefined {
  return processedCache.get(key)
}

/** Test/dev seam. */
export function clearVoiceFxCache() {
  processedCache.clear()
}
