/**
 * Audio model tests that run without a DOM: the shared mix curves (keyframes,
 * fades, track gain, ducking), voice-FX signatures and the deterministic music
 * generator.
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  DUCK_LEVEL,
  audibleClips,
  curveIsFlat,
  duckingFactor,
  sampleGainCurve,
  samplePanCurve,
  voiceIntervals,
} from '../src/audio/mixGraph.ts'
import {
  DEFAULT_VOICE_FX,
  VOICE_FX_PRESETS,
  fxIsNeutral,
  voiceFxSignature,
} from '../src/audio/voiceFx.ts'
import { DEFAULT_MUSIC_PARAMS, MUSIC_PRESETS, renderMusic } from '../src/audio/musicGenerator.ts'
import { emptyProject } from '../src/state/store.ts'
import type { Clip, Project } from '../src/state/types.ts'

function audioClip(partial: Partial<Clip> = {}): Clip {
  return {
    id: 'a',
    trackId: 'a1',
    kind: 'audio',
    name: 'clip',
    start: 0,
    duration: 4,
    soundId: 'punch',
    volume: 1,
    fadeIn: 0,
    fadeOut: 0,
    ...partial,
  }
}

function projectWith(clips: Clip[], mutate?: (p: Project) => void): Project {
  const p = emptyProject('audio-test')
  p.clips = clips
  mutate?.(p)
  return p
}

// ------------------------------------------------------------------ mix curves

test('la curva de ganancia aplica fades y volumen', () => {
  const clip = audioClip({ volume: 0.8, fadeIn: 1, fadeOut: 1 })
  const p = projectWith([clip])
  const curve = sampleGainCurve(p, clip, { playOffset: 0, playDuration: 4 }, [])
  // Al inicio, casi silencio (fade in) y a mitad, el volumen pleno.
  assert.ok(curve[0] < 0.05)
  assert.ok(Math.abs(curve[Math.floor(curve.length / 2)] - 0.8) < 0.02)
  assert.ok(curve[curve.length - 1] < 0.05)
  assert.equal(curveIsFlat(curve), false)
})

test('los keyframes de volumen dominan sobre el volumen estático', () => {
  const clip = audioClip({
    volume: 1,
    keyframes: { volume: [
      { t: 0, v: 0.2, e: 'linear' },
      { t: 4, v: 1.2, e: 'linear' },
    ] },
  })
  const p = projectWith([clip])
  const curve = sampleGainCurve(p, clip, { playOffset: 0, playDuration: 4 }, [])
  assert.ok(Math.abs(curve[0] - 0.2) < 0.02)
  assert.ok(curve[curve.length - 1] > 1.1)
})

test('la ganancia de pista multiplica la del clip', () => {
  const clip = audioClip({ volume: 1 })
  const p = projectWith([clip], (proj) => {
    proj.tracks = proj.tracks.map((t) => (t.id === 'a1' ? { ...t, gain: 0.5 } : t))
  })
  const curve = sampleGainCurve(p, clip, { playOffset: 0, playDuration: 4 }, [])
  assert.ok(Math.abs(curve[0] - 0.5) < 0.02)
})

test('el pan combina clip + pista y se acota a ±1', () => {
  const clip = audioClip({ pan: 0.8 })
  const p = projectWith([clip], (proj) => {
    proj.tracks = proj.tracks.map((t) => (t.id === 'a1' ? { ...t, pan: 0.6 } : t))
  })
  const curve = samplePanCurve(p, clip, { playOffset: 0, playDuration: 4 })
  assert.equal(curve[0], 1)
})

// ------------------------------------------------------------------ ducking

test('voiceIntervals sólo cuenta clips en pistas con rol de voz', () => {
  const voice = audioClip({ id: 'v', trackId: 'a2', start: 1, duration: 2 })
  const music = audioClip({ id: 'm', trackId: 'a1', start: 0, duration: 8 })
  const p = projectWith([voice, music], (proj) => {
    proj.tracks = proj.tracks.map((t) =>
      t.id === 'a2' ? { ...t, audioRole: 'voice' as const } : t,
    )
  })
  const intervals = voiceIntervals(p)
  assert.deepEqual(intervals, [{ start: 1, end: 3 }])
})

test('la música con ducking se agacha mientras habla la voz y se recupera después', () => {
  const intervals = [{ start: 1, end: 3 }]
  const musicTrack = {
    id: 'a1',
    name: 'M',
    kind: 'audio' as const,
    muted: false,
    hidden: false,
    locked: false,
    duckUnderVoice: true,
  }
  assert.equal(duckingFactor(intervals, musicTrack, 0.5), 1)
  assert.ok(Math.abs(duckingFactor(intervals, musicTrack, 2) - DUCK_LEVEL) < 1e-9)
  assert.equal(duckingFactor(intervals, musicTrack, 4), 1)
  // Sin la bandera, nada cambia.
  assert.equal(duckingFactor(intervals, { ...musicTrack, duckUnderVoice: false }, 2), 1)
})

test('el ducking entra en la curva final de ganancia', () => {
  const voice = audioClip({ id: 'v', trackId: 'a2', start: 1, duration: 2 })
  const music = audioClip({ id: 'm', trackId: 'a1', start: 0, duration: 4 })
  const p = projectWith([voice, music], (proj) => {
    proj.tracks = proj.tracks.map((t) => {
      if (t.id === 'a2') return { ...t, audioRole: 'voice' as const }
      if (t.id === 'a1') return { ...t, duckUnderVoice: true }
      return t
    })
  })
  const curve = sampleGainCurve(p, music, { playOffset: 0, playDuration: 4 }, voiceIntervals(p))
  const atHalf = curve[Math.floor(curve.length / 2)] // t=2, dentro de la voz
  const atStart = curve[0]
  assert.ok(Math.abs(atStart - 1) < 0.02)
  assert.ok(Math.abs(atHalf - DUCK_LEVEL) < 0.02)
})

// ------------------------------------------------------------------ solo/mute en audibleClips

test('mute y solo de pista filtran audibleClips', () => {
  const m = audioClip({ id: 'm', trackId: 'a1' })
  const s = audioClip({ id: 's', trackId: 'a2' })
  let p = projectWith([m, s], (proj) => {
    proj.tracks = proj.tracks.map((t) => (t.id === 'a1' ? { ...t, muted: true } : t))
  })
  assert.deepEqual(audibleClips(p).map((c) => c.id), ['s'])

  p = projectWith([m, s], (proj) => {
    proj.tracks = proj.tracks.map((t) => (t.id === 'a1' ? { ...t, solo: true } : t))
  })
  assert.deepEqual(audibleClips(p).map((c) => c.id), ['m'])
})

// ------------------------------------------------------------------ voice FX

test('la firma de la cadena de voz cambia con cualquier parámetro', () => {
  const a = voiceFxSignature({ ...DEFAULT_VOICE_FX })
  const b = voiceFxSignature({ ...DEFAULT_VOICE_FX, pitchSemitones: -3 })
  const c = voiceFxSignature({ ...DEFAULT_VOICE_FX, reverbMix: 0.4 })
  assert.notEqual(a, b)
  assert.notEqual(a, c)
  assert.equal(a, voiceFxSignature({ ...DEFAULT_VOICE_FX }))
})

test('los presets de voz existen y ninguno es neutral salvo "original"', () => {
  for (const id of ['original', 'robot', 'radio', 'monstruo']) {
    assert.ok(VOICE_FX_PRESETS[id], id)
  }
  assert.equal(fxIsNeutral({ ...DEFAULT_VOICE_FX, ...VOICE_FX_PRESETS.original, preset: 'original' }), true)
  for (const id of ['robot', 'radio', 'monstruo']) {
    assert.equal(
      fxIsNeutral({ ...DEFAULT_VOICE_FX, ...VOICE_FX_PRESETS[id], preset: id }),
      false,
      id,
    )
  }
})

// ------------------------------------------------------------------ música

test('renderMusic es determinista: misma semilla, mismos samples', () => {
  const params = { ...DEFAULT_MUSIC_PARAMS, duration: 2, seed: 777 }
  const a = renderMusic(params, 22050)
  const b = renderMusic(params, 22050)
  assert.equal(a.length, b.length)
  for (let i = 0; i < a.length; i += 997) {
    assert.equal(a[i], b[i], `sample ${i}`)
  }
})

test('cambiar la semilla cambia la pieza; cambiar la escala también', () => {
  const base = { ...DEFAULT_MUSIC_PARAMS, duration: 2, seed: 777 }
  const a = renderMusic(base, 22050)
  const b = renderMusic({ ...base, seed: 778 }, 22050)
  const c = renderMusic({ ...base, scale: 'phrygian' as const }, 22050)
  const differs = (x: Float32Array, y: Float32Array) => {
    for (let i = 0; i < x.length; i += 997) if (x[i] !== y[i]) return true
    return false
  }
  assert.equal(differs(a, b), true)
  assert.equal(differs(a, c), true)
})

test('renderMusic produce señal real, normalizada y de la duración pedida', () => {
  const data = renderMusic({ ...DEFAULT_MUSIC_PARAMS, duration: 3, seed: 42 }, 22050)
  assert.equal(data.length, 3 * 22050)
  let peak = 0
  let energy = 0
  for (let i = 0; i < data.length; i++) {
    peak = Math.max(peak, Math.abs(data[i]))
    energy += data[i] * data[i]
  }
  assert.ok(peak > 0.5 && peak <= 0.9, `pico ${peak}`)
  assert.ok(energy / data.length > 1e-4, 'no es silencio')
})

test('los cinco presets musicales están completos', () => {
  for (const id of ['batalla', 'tension', 'heroico', 'misterio', 'calma']) {
    const preset = MUSIC_PRESETS[id]
    assert.ok(preset, id)
    assert.ok((preset.bpm ?? 0) >= 60, id)
    assert.ok(preset.layers, id)
  }
})

test('capas desactivadas realmente silencian su parte', () => {
  const silent = renderMusic(
    {
      ...DEFAULT_MUSIC_PARAMS,
      duration: 2,
      seed: 3,
      layers: { drums: false, bass: false, pad: false, lead: false },
    },
    22050,
  )
  let energy = 0
  for (let i = 0; i < silent.length; i++) energy += silent[i] * silent[i]
  assert.equal(energy, 0)
})
