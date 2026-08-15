/**
 * Determinism and catalog invariants for the effect system: same input → same
 * frame, in preview and export alike.
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import { hashString } from '../src/effects/renderers.ts'
import { EFFECTS, EFFECTS_BY_ID } from '../src/effects/catalog.ts'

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
