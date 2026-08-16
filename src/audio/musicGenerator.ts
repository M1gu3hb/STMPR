/**
 * Parametric, deterministic music generator.
 *
 * Everything is synthesised sample by sample from a seeded PRNG — no samples, no
 * external assets, no Web Audio graph — so the same parameters always produce the
 * same buffer, offline, at any sample rate. The output becomes a normal audio
 * asset (WAV blob + AudioBuffer + peaks) that mixes, trims and exports like any
 * imported file.
 *
 * Layers: drums (kick/snare/hat patterns), bass (root-note groove), pad (slow
 * triad swells) and lead (pentatonic motif). Presets pick keys, scales, tempi and
 * layer mixes for five moods; every knob remains editable.
 */

export interface MusicParams {
  bpm: number
  /** Beats per bar (top of the time signature; the pulse is quarter notes). */
  beatsPerBar: number
  /** Root note as semitones from A4 = 440 Hz (e.g. -12 = A3, -9 = C4). */
  rootSemitones: number
  scale: 'minor' | 'major' | 'pentMinor' | 'dorian' | 'phrygian'
  /** 0..1 — density and drive of the arrangement. */
  intensity: number
  /** Seconds of rendered music. */
  duration: number
  seed: number
  layers: { drums: boolean; bass: boolean; pad: boolean; lead: boolean }
}

export const MUSIC_SCALES: Record<MusicParams['scale'], number[]> = {
  minor: [0, 2, 3, 5, 7, 8, 10],
  major: [0, 2, 4, 5, 7, 9, 11],
  pentMinor: [0, 3, 5, 7, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
}

export const MUSIC_PRESETS: Record<string, Partial<MusicParams> & { label: string }> = {
  batalla: {
    label: 'Batalla',
    bpm: 148,
    beatsPerBar: 4,
    rootSemitones: -12,
    scale: 'phrygian',
    intensity: 0.9,
    layers: { drums: true, bass: true, pad: false, lead: true },
  },
  tension: {
    label: 'Tensión',
    bpm: 96,
    beatsPerBar: 4,
    rootSemitones: -10,
    scale: 'minor',
    intensity: 0.55,
    layers: { drums: true, bass: true, pad: true, lead: false },
  },
  heroico: {
    label: 'Heroico',
    bpm: 120,
    beatsPerBar: 4,
    rootSemitones: -9,
    scale: 'major',
    intensity: 0.75,
    layers: { drums: true, bass: true, pad: true, lead: true },
  },
  misterio: {
    label: 'Misterio',
    bpm: 76,
    beatsPerBar: 3,
    rootSemitones: -14,
    scale: 'dorian',
    intensity: 0.4,
    layers: { drums: false, bass: true, pad: true, lead: true },
  },
  calma: {
    label: 'Calma',
    bpm: 84,
    beatsPerBar: 4,
    rootSemitones: -9,
    scale: 'major',
    intensity: 0.3,
    layers: { drums: false, bass: false, pad: true, lead: true },
  },
}

export const DEFAULT_MUSIC_PARAMS: MusicParams = {
  bpm: 120,
  beatsPerBar: 4,
  rootSemitones: -12,
  scale: 'minor',
  intensity: 0.7,
  duration: 16,
  seed: 1234,
  layers: { drums: true, bass: true, pad: true, lead: true },
}

function mulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a += 0x6d2b79f5
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const freqOf = (semis: number) => 440 * Math.pow(2, semis / 12)

/**
 * Renders the piece into a Float32Array at `sampleRate`. Pure and deterministic:
 * this is what the unit tests call twice and compare byte for byte.
 */
export function renderMusic(
  params: MusicParams,
  sampleRate = 44100,
): Float32Array<ArrayBuffer> {
  const length = Math.max(1, Math.floor(params.duration * sampleRate))
  const out = new Float32Array(length)
  const rand = mulberry32(params.seed)
  const scale = MUSIC_SCALES[params.scale]
  const beatSec = 60 / params.bpm
  const barSec = beatSec * params.beatsPerBar
  const totalBeats = Math.ceil(params.duration / beatSec)
  const intensity = Math.max(0, Math.min(1, params.intensity))

  // ---- composition plan (all decided up front from the seed) -------------
  // Chord progression: one scale degree per bar.
  const bars = Math.ceil(params.duration / barSec)
  const degreeChoices = [0, 3, 4, 5, 2]
  const progression = Array.from({ length: bars }, () =>
    degreeChoices[Math.floor(rand() * degreeChoices.length)],
  )
  progression[0] = 0

  // Lead motif: an 8-step pattern over two octaves, mutated every 4 bars.
  const motif = Array.from({ length: 8 }, () => Math.floor(rand() * (scale.length * 2)))
  // Hat pattern per beat subdivision, snare on the backbeat.
  const hatPattern = Array.from({ length: 4 }, () => rand() < 0.4 + intensity * 0.5)

  const addKick = (at: number) => {
    const start = Math.floor(at * sampleRate)
    const dur = 0.16
    for (let i = 0; i < dur * sampleRate && start + i < length; i++) {
      const t = i / sampleRate
      const env = Math.exp(-t * 26)
      const freq = 120 * Math.exp(-t * 18) + 42
      out[start + i] += Math.sin(2 * Math.PI * freq * t) * env * 0.9 * (0.5 + intensity * 0.5)
    }
  }

  const addSnare = (at: number, rand01: number) => {
    const start = Math.floor(at * sampleRate)
    const dur = 0.14
    const noiseState = (params.seed ^ Math.floor(at * 1000) ^ Math.floor(rand01 * 1e6)) >>> 0
    const noise = mulberry32(noiseState)
    for (let i = 0; i < dur * sampleRate && start + i < length; i++) {
      const t = i / sampleRate
      const env = Math.exp(-t * 30)
      const tone = Math.sin(2 * Math.PI * 190 * t) * 0.4
      out[start + i] += (tone + (noise() * 2 - 1) * 0.8) * env * 0.5 * (0.4 + intensity * 0.6)
    }
  }

  const addHat = (at: number) => {
    const start = Math.floor(at * sampleRate)
    const dur = 0.045
    const noise = mulberry32((params.seed ^ Math.floor(at * 2048)) >>> 0)
    for (let i = 0; i < dur * sampleRate && start + i < length; i++) {
      const t = i / sampleRate
      const env = Math.exp(-t * 90)
      out[start + i] += (noise() * 2 - 1) * env * 0.16 * (0.3 + intensity * 0.7)
    }
  }

  const addTone = (
    at: number,
    durSec: number,
    freq: number,
    gain: number,
    shape: 'saw' | 'sine' | 'triangle',
    attack = 0.01,
    release = 0.1,
  ) => {
    const start = Math.floor(at * sampleRate)
    const total = Math.floor(durSec * sampleRate)
    for (let i = 0; i < total && start + i < length; i++) {
      const t = i / sampleRate
      const phase = freq * t
      let sample: number
      if (shape === 'saw') {
        // Band-limited-ish saw: sum of 6 harmonics keeps aliasing tolerable.
        sample = 0
        for (let h = 1; h <= 6; h++) sample += Math.sin(2 * Math.PI * phase * h) / h
        sample *= 0.45
      } else if (shape === 'triangle') {
        sample = Math.asin(Math.sin(2 * Math.PI * phase)) * (2 / Math.PI)
      } else {
        sample = Math.sin(2 * Math.PI * phase)
      }
      const env =
        Math.min(1, t / Math.max(0.001, attack)) *
        Math.min(1, Math.max(0, (durSec - t) / Math.max(0.001, release)))
      out[start + i] += sample * env * gain
    }
  }

  // ---- lay down the layers ----------------------------------------------
  for (let beat = 0; beat < totalBeats; beat++) {
    const at = beat * beatSec
    const bar = Math.floor(at / barSec)
    const beatInBar = beat % params.beatsPerBar
    const degree = progression[Math.min(bar, progression.length - 1)]
    const rootSemis = params.rootSemitones + scale[degree % scale.length]

    if (params.layers.drums) {
      if (beatInBar === 0 || (intensity > 0.6 && beatInBar === Math.floor(params.beatsPerBar / 2))) {
        addKick(at)
      }
      if (params.beatsPerBar >= 4 && beatInBar === 2) addSnare(at, rand())
      for (let sub = 0; sub < 2; sub++) {
        if (hatPattern[(beat * 2 + sub) % hatPattern.length]) {
          addHat(at + sub * (beatSec / 2))
        }
      }
    }

    if (params.layers.bass) {
      const octaveDown = rootSemis - 24
      const pattern = intensity > 0.65 ? [0, 0.5] : [0]
      for (const off of pattern) {
        addTone(at + off * beatSec, beatSec * 0.48, freqOf(octaveDown), 0.34, 'saw', 0.005, 0.05)
      }
    }

    if (params.layers.lead && beatInBar % 1 === 0) {
      const step = motif[(beat + Math.floor(bar / 4)) % motif.length]
      const semis =
        params.rootSemitones + scale[step % scale.length] + 12 * Math.floor(step / scale.length)
      if (rand() < 0.35 + intensity * 0.5) {
        addTone(at, beatSec * 0.9, freqOf(semis), 0.14 + intensity * 0.08, 'triangle', 0.02, 0.2)
      }
    }
  }

  if (params.layers.pad) {
    for (let bar = 0; bar < bars; bar++) {
      const at = bar * barSec
      const degree = progression[Math.min(bar, progression.length - 1)]
      const root = params.rootSemitones + scale[degree % scale.length] - 12
      const third = root + scale[(degree + 2) % scale.length] - scale[degree % scale.length]
      const fifth = root + 7
      for (const semis of [root, third, fifth]) {
        addTone(at, barSec * 1.05, freqOf(semis), 0.075 + intensity * 0.04, 'sine', barSec * 0.3, barSec * 0.4)
      }
    }
  }

  // ---- normalise ---------------------------------------------------------
  let peak = 0
  for (let i = 0; i < length; i++) peak = Math.max(peak, Math.abs(out[i]))
  if (peak > 0.001) {
    const gain = 0.89 / peak
    for (let i = 0; i < length; i++) out[i] *= gain
  }
  return out
}

/** Renders into an AudioBuffer of the given context. */
export function renderMusicBuffer(
  params: MusicParams,
  ctx: BaseAudioContext,
): AudioBuffer {
  const data = renderMusic(params, ctx.sampleRate)
  const buffer = ctx.createBuffer(1, data.length, ctx.sampleRate)
  buffer.copyToChannel(data, 0)
  return buffer
}
