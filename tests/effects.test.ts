/**
 * Determinism and catalog invariants for the effect system: same input → same
 * frame, in preview and export alike.
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  CAMERA_RENDERERS,
  OVERLAY_RENDERERS,
  POST_NEEDS_SOURCE,
  POST_RENDERERS,
  hashString,
} from '../src/effects/renderers.ts'
import { EFFECTS, EFFECTS_BY_ID } from '../src/effects/catalog.ts'
import { SCENE_PRESETS } from '../src/presets/scenePresets.ts'
import { SOUNDS_BY_ID } from '../src/audio/library.ts'

test('hashString is deterministic and collision-friendly across effect ids', () => {
  assert.equal(hashString('energy-beam'), hashString('energy-beam'))
  const hashes = new Set(EFFECTS.map((e) => hashString(e.id)))
  assert.equal(hashes.size, EFFECTS.length)
})

test('every effect declares defaults for the controls it exposes', () => {
  for (const effect of EFFECTS) {
    assert.ok(effect.defaultDuration > 0, `${effect.id} has a duration`)
    if (effect.controls.includes('variant')) {
      assert.ok(effect.variants && effect.variants.length > 0, `${effect.id} lists variants`)
      assert.ok(
        effect.variants!.some((v) => v.id === effect.defaults.variant),
        `${effect.id} default variant exists`,
      )
    }
    if (effect.controls.includes('color')) {
      assert.match(effect.defaults.color, /^#[0-9a-fA-F]{3,8}$/, `${effect.id} default color`)
    }
  }
})

test('catalog ids are unique and the index matches', () => {
  const ids = new Set(EFFECTS.map((e) => e.id))
  assert.equal(ids.size, EFFECTS.length)
  for (const e of EFFECTS) assert.equal(EFFECTS_BY_ID[e.id], e)
})

test('cada efecto del catálogo tiene renderer registrado en su capa', () => {
  for (const effect of EFFECTS) {
    const registry =
      effect.layer === 'overlay'
        ? OVERLAY_RENDERERS
        : effect.layer === 'camera'
          ? CAMERA_RENDERERS
          : POST_RENDERERS
    assert.equal(
      typeof registry[effect.id],
      'function',
      `${effect.id} (${effect.layer}) sin renderer`,
    )
  }
})

test('ningún renderer registrado queda fuera del catálogo (sin efectos fantasma)', () => {
  const ids = new Set(EFFECTS.map((e) => e.id))
  for (const key of [
    ...Object.keys(OVERLAY_RENDERERS),
    ...Object.keys(CAMERA_RENDERERS),
    ...Object.keys(POST_RENDERERS),
  ]) {
    assert.ok(ids.has(key), `renderer ${key} sin entrada de catálogo`)
  }
})

test('POST_NEEDS_SOURCE sólo contiene efectos post reales', () => {
  for (const id of POST_NEEDS_SOURCE) {
    assert.equal(EFFECTS_BY_ID[id]?.layer, 'post', id)
  }
})

test('el catálogo contiene los 20 efectos nuevos de esta iteración', () => {
  const nuevos = [
    'beam-charge',
    'beam-clash',
    'shockwave-ring',
    'afterimage-trail',
    'lightning-arc',
    'transformation-flare',
    'teleport-burst',
    'impact-crater',
    'ground-crack',
    'debris-burst',
    'flame-aura',
    'wind-vortex',
    'heat-distortion',
    'energy-rain',
    'comic-impact',
    'halftone',
    'light-rays',
    'chromatic-shock',
    'freeze-burst',
    'screen-distortion',
  ]
  assert.equal(nuevos.length, 20)
  for (const id of nuevos) {
    assert.ok(EFFECTS_BY_ID[id], `falta ${id}`)
  }
})

test('los presets de escena sólo referencian efectos y sonidos existentes', () => {
  assert.ok(SCENE_PRESETS.length >= 14, `hay ${SCENE_PRESETS.length} presets`)
  for (const preset of SCENE_PRESETS) {
    const clips = preset.build(0)
    assert.ok(clips.length > 0, preset.id)
    for (const clip of clips) {
      if (clip.kind === 'effect') {
        assert.ok(EFFECTS_BY_ID[clip.effectId ?? ''], `${preset.id} → efecto ${clip.effectId}`)
        assert.ok(typeof clip.effectSeed === 'number', `${preset.id} → ${clip.effectId} sin seed`)
      }
      if (clip.kind === 'audio' && clip.soundId) {
        assert.ok(SOUNDS_BY_ID[clip.soundId], `${preset.id} → sonido ${clip.soundId}`)
      }
    }
  }
})

test('dos clips del mismo efecto reciben semillas distintas; un preset es determinista en estructura', () => {
  const a = SCENE_PRESETS[0].build(0)
  const b = SCENE_PRESETS[0].build(0)
  // La estructura temporal es idéntica…
  assert.deepEqual(
    a.map((c) => [c.kind, c.start, c.duration, c.effectId ?? c.soundId]),
    b.map((c) => [c.kind, c.start, c.duration, c.effectId ?? c.soundId]),
  )
  // …pero cada instancia recibe su propia semilla (dos "impact" nunca gemelos).
  const seedsA = a.filter((c) => c.kind === 'effect').map((c) => c.effectSeed)
  const seedsB = b.filter((c) => c.kind === 'effect').map((c) => c.effectSeed)
  assert.notDeepEqual(seedsA, seedsB)
})
