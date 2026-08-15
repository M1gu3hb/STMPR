/**
 * Procedurally synthesised sound library.
 *
 * Every sound is generated in the browser from noise and oscillators — nothing is
 * sampled, downloaded or shipped as an asset. That keeps the bundle tiny, removes any
 * licensing question entirely (no copyrighted franchise audio anywhere), and gives us
 * real AudioBuffers, so timeline waveforms are genuine rather than decorative.
 *
 * Each synth writes into a Float32Array and is deterministic.
 */

export interface SoundDef {
  id: string
  name: string
  category: string
  /** Seconds. */
  duration: number
  synth: (out: Float32Array, sampleRate: number) => void
}

// ------------------------------------------------------------------ helpers

function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a += 0x6d2b79f5
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1
  }
}

/** One-pole lowpass coefficient for a given cutoff. */
function lpCoeff(cutoff: number, sampleRate: number): number {
  return 1 - Math.exp((-2 * Math.PI * Math.max(1, cutoff)) / sampleRate)
}

/** Percussive envelope: fast attack, exponential decay. */
function perc(t: number, duration: number, attack = 0.004, curve = 4): number {
  if (t < attack) return t / attack
  const d = (t - attack) / Math.max(0.0001, duration - attack)
  return Math.max(0, Math.pow(1 - Math.min(1, d), curve))
}

/** Smooth in/out envelope for sustained sounds. */
function ads(t: number, duration: number, attack: number, release: number): number {
  const inA = Math.min(1, t / attack)
  const outA = Math.min(1, (duration - t) / release)
  return Math.max(0, Math.min(inA, outA))
}

function softClip(x: number): number {
  return Math.tanh(x * 1.2)
}

// ------------------------------------------------------------------ synths

/** Low body thump plus a filtered noise slap — the basis of most impacts. */
function makeHit(
  startHz: number,
  endHz: number,
  noiseCut: number,
  bodyMix: number,
  curve: number,
  seed: number,
) {
  return (out: Float32Array, sr: number) => {
    const r = rng(seed)
    const dur = out.length / sr
    let lp = 0
    let phase = 0
    const a = lpCoeff(noiseCut, sr)
    for (let i = 0; i < out.length; i++) {
      const t = i / sr
      const e = perc(t, dur, 0.003, curve)
      // Pitch drop gives the hit its weight.
      const f = endHz + (startHz - endHz) * Math.pow(1 - t / dur, 3)
      phase += (2 * Math.PI * f) / sr
      const body = Math.sin(phase) * bodyMix
      lp += (r() - lp) * a
      const slap = lp * (1 - bodyMix) * (0.4 + perc(t, dur * 0.35, 0.001, 6))
      out[i] = softClip((body + slap) * e)
    }
  }
}

/** Band-limited noise sweep — whooshes and air movement. */
function makeWhoosh(dur: number, peakHz: number, seed: number, sharpness = 2) {
  return (out: Float32Array, sr: number) => {
    const r = rng(seed)
    let lp = 0
    let lp2 = 0
    for (let i = 0; i < out.length; i++) {
      const t = i / sr
      const p = t / dur
      // Cutoff rises then falls, sweeping the noise through the spectrum.
      const bell = Math.sin(Math.min(1, p) * Math.PI)
      const cutoff = 200 + peakHz * Math.pow(bell, sharpness)
      const a = lpCoeff(cutoff, sr)
      const n = r()
      lp += (n - lp) * a
      // Subtract a slower lowpass to make it a bandpass.
      lp2 += (lp - lp2) * lpCoeff(120, sr)
      out[i] = softClip((lp - lp2) * 2.4 * bell * ads(t, dur, 0.02, 0.08))
    }
  }
}

/** Detuned saw stack with vibrato — sci-fi beams and energy tones. */
function makeTone(
  dur: number,
  startHz: number,
  endHz: number,
  partials: number,
  vibrato: number,
  seed: number,
) {
  return (out: Float32Array, sr: number) => {
    const phases = new Float32Array(partials)
    const detune = rng(seed)
    const offsets = Array.from({ length: partials }, () => 1 + detune() * 0.012)
    let lp = 0
    for (let i = 0; i < out.length; i++) {
      const t = i / sr
      const p = t / dur
      const vib = 1 + Math.sin(t * vibrato * 2 * Math.PI) * 0.02
      const f = (startHz + (endHz - startHz) * p) * vib
      let s = 0
      for (let k = 0; k < partials; k++) {
        phases[k] += (2 * Math.PI * f * offsets[k] * (k + 1) * 0.5) / sr
        // Saw-ish via odd harmonics of a sine stack.
        s += Math.sin(phases[k]) / (k + 1)
      }
      lp += (s - lp) * lpCoeff(2600 + 3000 * p, sr)
      out[i] = softClip(lp * 0.5 * ads(t, dur, 0.03, 0.12))
    }
  }
}

/** Layered noise blast with a long low tail — explosions. */
function makeExplosion(dur: number, depth: number, seed: number) {
  return (out: Float32Array, sr: number) => {
    const r = rng(seed)
    let lp = 0
    let lp2 = 0
    let phase = 0
    for (let i = 0; i < out.length; i++) {
      const t = i / sr
      const p = t / dur
      // Cutoff collapses over time: bright crack settling into a low rumble.
      const cutoff = 60 + 5200 * Math.pow(1 - p, 3)
      lp += (r() - lp) * lpCoeff(cutoff, sr)
      lp2 += (lp - lp2) * lpCoeff(90, sr)
      const f = 52 * depth * (1 - p * 0.45)
      phase += (2 * Math.PI * f) / sr
      const sub = Math.sin(phase) * 0.55 * Math.pow(1 - p, 1.6)
      const crack = lp * Math.pow(1 - p, 1.2)
      out[i] = softClip((crack * 1.4 + lp2 * 1.1 + sub) * ads(t, dur, 0.002, dur * 0.5))
    }
  }
}

/** Slow-moving filtered noise — wind, room tone, rain. */
function makeAmbience(dur: number, cutoff: number, highpass: number, motion: number, seed: number) {
  return (out: Float32Array, sr: number) => {
    const r = rng(seed)
    let lp = 0
    let hp = 0
    for (let i = 0; i < out.length; i++) {
      const t = i / sr
      // Two slow LFOs keep the bed from sounding static or obviously looped.
      const mod =
        1 + Math.sin(t * motion * 0.7) * 0.35 + Math.sin(t * motion * 0.23 + 1.3) * 0.25
      lp += (r() - lp) * lpCoeff(cutoff * mod, sr)
      hp += (lp - hp) * lpCoeff(highpass, sr)
      out[i] = softClip((lp - hp) * 1.6 * ads(t, dur, 0.6, 0.6))
    }
  }
}

/** Sparse rattling debris. */
function makeDebris(dur: number, seed: number) {
  return (out: Float32Array, sr: number) => {
    const r = rng(seed)
    const hits = 42
    for (let n = 0; n < hits; n++) {
      const at = Math.abs(r()) * dur * 0.85
      const len = 0.02 + Math.abs(r()) * 0.06
      const f = 400 + Math.abs(r()) * 2600
      const amp = 0.25 + Math.abs(r()) * 0.5
      const start = Math.floor(at * sr)
      const count = Math.floor(len * sr)
      let phase = 0
      for (let i = 0; i < count; i++) {
        const idx = start + i
        if (idx >= out.length) break
        const e = Math.pow(1 - i / count, 5)
        phase += (2 * Math.PI * f) / sr
        // Later debris is quieter, as if settling.
        out[idx] += Math.sin(phase) * e * amp * (1 - at / dur) * 0.5
      }
    }
    for (let i = 0; i < out.length; i++) out[i] = softClip(out[i])
  }
}

/** Electric crackle: noise gated by fast random bursts. */
function makeElectric(dur: number, seed: number) {
  return (out: Float32Array, sr: number) => {
    const r = rng(seed)
    let lp = 0
    let gate = 0
    let hold = 0
    for (let i = 0; i < out.length; i++) {
      const t = i / sr
      if (hold <= 0) {
        gate = Math.abs(r()) > 0.45 ? 1 : 0
        hold = Math.floor((0.004 + Math.abs(r()) * 0.02) * sr)
      }
      hold--
      lp += (r() - lp) * lpCoeff(3200, sr)
      const hiss = lp - lp * 0.4
      out[i] = softClip(hiss * gate * 1.5 * ads(t, dur, 0.01, 0.25))
    }
  }
}

/** Rising stepped sweep — power-up. */
function makePowerUp(dur: number, seed: number) {
  return (out: Float32Array, sr: number) => {
    const r = rng(seed)
    let phase = 0
    let phase2 = 0
    let lp = 0
    const steps = 9
    for (let i = 0; i < out.length; i++) {
      const t = i / sr
      const p = t / dur
      // Quantised pitch makes it read as an arpeggio rather than a siren.
      const step = Math.floor(p * steps) / steps
      const f = 180 * Math.pow(2, step * 2.2)
      phase += (2 * Math.PI * f) / sr
      phase2 += (2 * Math.PI * f * 1.5) / sr
      const tone = Math.sin(phase) + Math.sin(phase2) * 0.4
      lp += (r() - lp) * lpCoeff(1800 + 5000 * p, sr)
      const shimmer = lp * 0.25 * p
      out[i] = softClip((tone * 0.5 + shimmer) * ads(t, dur, 0.02, 0.2) * (0.4 + p * 0.6))
    }
  }
}

/** Descending glissando with a noise tail — teleport. */
function makeTeleport(dur: number, seed: number) {
  return (out: Float32Array, sr: number) => {
    const r = rng(seed)
    let phase = 0
    let lp = 0
    for (let i = 0; i < out.length; i++) {
      const t = i / sr
      const p = t / dur
      const f = 1400 * Math.pow(0.06, p)
      phase += (2 * Math.PI * f) / sr
      lp += (r() - lp) * lpCoeff(600 + 4000 * (1 - p), sr)
      out[i] = softClip((Math.sin(phase) * 0.6 + lp * 0.4) * ads(t, dur, 0.01, 0.3))
    }
  }
}

/**
 * Simple percussive music bed built from a kick/snare/hat pattern plus a bass line.
 * Original, generated, and loop-friendly — safe to ship in a demo.
 */
function makeMusic(dur: number, bpm: number, seed: number) {
  return (out: Float32Array, sr: number) => {
    const r = rng(seed)
    const beat = 60 / bpm
    const step = beat / 2
    const steps = Math.floor(dur / step)
    // Minor pentatonic root movement — dark but not dissonant.
    const roots = [55, 55, 65.41, 49, 55, 55, 73.42, 65.41]

    for (let s = 0; s < steps; s++) {
      const at = s * step
      const start = Math.floor(at * sr)
      const bar = Math.floor(s / 8) % roots.length
      const inBar = s % 8

      const add = (len: number, fn: (t: number, e: number) => number) => {
        const count = Math.floor(len * sr)
        for (let i = 0; i < count; i++) {
          const idx = start + i
          if (idx >= out.length) break
          const t = i / sr
          const e = Math.pow(1 - i / count, 3)
          out[idx] += fn(t, e)
        }
      }

      // Kick on 1 and the "and" of 3.
      if (inBar === 0 || inBar === 5) {
        let phase = 0
        add(0.28, (t, e) => {
          const f = 48 + 110 * Math.pow(1 - t / 0.28, 4)
          phase += (2 * Math.PI * f) / sr
          return Math.sin(phase) * e * 0.85
        })
      }
      // Snare on the backbeat.
      if (inBar === 4) {
        add(0.2, (_t, e) => r() * e * 0.4)
      }
      // Hats on every step, accented off-beat.
      add(0.06, (_t, e) => r() * e * (inBar % 2 ? 0.16 : 0.08))

      // Bass follows the root.
      let bphase = 0
      const f = roots[bar]
      add(step * 0.9, (_t, e) => {
        bphase += (2 * Math.PI * f) / sr
        return (Math.sin(bphase) + Math.sin(bphase * 2) * 0.25) * Math.max(e, 0.3) * 0.28
      })
    }

    // Master shaping.
    let lp = 0
    for (let i = 0; i < out.length; i++) {
      lp += (out[i] - lp) * lpCoeff(6500, sr)
      const t = i / sr
      out[i] = softClip(lp * 0.85 * ads(t, dur, 0.05, 0.4))
    }
  }
}

// ------------------------------------------------------------------ library

export const SOUND_LIBRARY: SoundDef[] = [
  // Impactos
  { id: 'punch', name: 'Punch', category: 'Impactos', duration: 0.3, synth: makeHit(190, 62, 2400, 0.5, 5, 11) },
  { id: 'heavy-hit', name: 'Heavy Hit', category: 'Impactos', duration: 0.62, synth: makeHit(150, 42, 1500, 0.62, 3.2, 23) },
  { id: 'kick', name: 'Kick', category: 'Impactos', duration: 0.34, synth: makeHit(165, 45, 900, 0.8, 5, 37) },
  { id: 'slam', name: 'Slam', category: 'Impactos', duration: 0.8, synth: makeHit(120, 38, 3200, 0.42, 2.4, 53) },

  // Anime / Sci-Fi
  { id: 'energy', name: 'Energy', category: 'Anime / Sci-Fi', duration: 0.9, synth: makeTone(0.9, 220, 660, 4, 6, 71) },
  { id: 'power-up', name: 'Power Up', category: 'Anime / Sci-Fi', duration: 1.3, synth: makePowerUp(1.3, 89) },
  { id: 'beam', name: 'Beam', category: 'Anime / Sci-Fi', duration: 1.1, synth: makeTone(1.1, 520, 300, 6, 11, 97) },
  { id: 'teleport', name: 'Teleport', category: 'Anime / Sci-Fi', duration: 0.75, synth: makeTeleport(0.75, 103) },
  { id: 'electric', name: 'Electric', category: 'Anime / Sci-Fi', duration: 0.85, synth: makeElectric(0.85, 109) },

  // Movimiento
  { id: 'whoosh', name: 'Whoosh', category: 'Movimiento', duration: 0.55, synth: makeWhoosh(0.55, 3200, 127) },
  { id: 'fast-whoosh', name: 'Fast Whoosh', category: 'Movimiento', duration: 0.3, synth: makeWhoosh(0.3, 4800, 131, 3) },
  { id: 'swing', name: 'Swing', category: 'Movimiento', duration: 0.45, synth: makeWhoosh(0.45, 2200, 139, 1.5) },

  // Ambiente
  { id: 'wind', name: 'Wind', category: 'Ambiente', duration: 4, synth: makeAmbience(4, 900, 120, 0.9, 149) },
  { id: 'room', name: 'Room', category: 'Ambiente', duration: 4, synth: makeAmbience(4, 420, 40, 0.35, 151) },
  { id: 'city', name: 'City', category: 'Ambiente', duration: 4, synth: makeAmbience(4, 1500, 90, 1.6, 157) },
  { id: 'rain', name: 'Rain', category: 'Ambiente', duration: 4, synth: makeAmbience(4, 5200, 900, 2.4, 163) },

  // Explosiones
  { id: 'small-explosion', name: 'Small Explosion', category: 'Explosiones', duration: 0.9, synth: makeExplosion(0.9, 1, 173) },
  { id: 'large-explosion', name: 'Large Explosion', category: 'Explosiones', duration: 1.8, synth: makeExplosion(1.8, 0.72, 179) },
  { id: 'debris', name: 'Debris', category: 'Explosiones', duration: 1.4, synth: makeDebris(1.4, 191) },

  // Música
  { id: 'music-battle', name: 'Battle Drums', category: 'Música', duration: 20, synth: makeMusic(20, 96, 211) },
  { id: 'music-tension', name: 'Tension', category: 'Música', duration: 20, synth: makeMusic(20, 72, 223) },
]

export const SOUNDS_BY_ID: Record<string, SoundDef> = Object.fromEntries(
  SOUND_LIBRARY.map((s) => [s.id, s]),
)

export const SOUND_CATEGORIES = [
  'Impactos',
  'Anime / Sci-Fi',
  'Movimiento',
  'Ambiente',
  'Explosiones',
  'Música',
]
