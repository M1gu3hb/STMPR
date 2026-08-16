/**
 * Keyframe math: evaluation, easing, split/trim conservation.
 * The split rule under test is the spec's: both halves bake the boundary value so
 * the animation is continuous across the cut.
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  easeValue,
  evaluateKeyframes,
  removeKeyframeAt,
  shiftKeyframeMap,
  splitKeyframeMap,
  upsertKeyframe,
  type Keyframe,
} from '../src/state/keyframes.ts'

const kfs: Keyframe[] = [
  { t: 0, v: 0, e: 'linear' },
  { t: 2, v: 100, e: 'linear' },
]

test('interpola linealmente entre dos keyframes', () => {
  assert.equal(evaluateKeyframes(kfs, 0, 42), 0)
  assert.equal(evaluateKeyframes(kfs, 1, 42), 50)
  assert.equal(evaluateKeyframes(kfs, 2, 42), 100)
})

test('antes del primero y después del último, el valor se mantiene', () => {
  assert.equal(evaluateKeyframes(kfs, -5, 42), 0)
  assert.equal(evaluateKeyframes(kfs, 99, 42), 100)
})

test('sin keyframes devuelve el valor estático', () => {
  assert.equal(evaluateKeyframes(undefined, 1, 42), 42)
  assert.equal(evaluateKeyframes([], 1, 42), 42)
})

test('hold mantiene el valor hasta el siguiente keyframe', () => {
  const held: Keyframe[] = [
    { t: 0, v: 10, e: 'hold' },
    { t: 2, v: 20, e: 'linear' },
  ]
  assert.equal(evaluateKeyframes(held, 1.99, 0), 10)
  assert.equal(evaluateKeyframes(held, 2, 0), 20)
})

test('las curvas de easing empiezan en 0 y terminan en 1', () => {
  for (const e of ['linear', 'easeIn', 'easeOut', 'easeInOut'] as const) {
    assert.equal(easeValue(e, 0), 0, e)
    assert.equal(easeValue(e, 1), 1, e)
  }
  // easeIn arranca lento; easeOut arranca rápido.
  assert.ok(easeValue('easeIn', 0.25) < 0.25)
  assert.ok(easeValue('easeOut', 0.25) > 0.25)
})

test('upsert mantiene la lista ordenada y reemplaza dentro del epsilon', () => {
  let list = upsertKeyframe(undefined, 2, 5)
  list = upsertKeyframe(list, 0.5, 1)
  list = upsertKeyframe(list, 1, 3)
  assert.deepEqual(list.map((k) => k.t), [0.5, 1, 2])
  // Reemplazo en el mismo instante, no duplicado.
  list = upsertKeyframe(list, 1, 99)
  assert.equal(list.length, 3)
  assert.equal(list.find((k) => k.t === 1)?.v, 99)
})

test('removeKeyframeAt elimina exactamente uno', () => {
  const list = upsertKeyframe(upsertKeyframe(undefined, 0, 1), 1, 2)
  const next = removeKeyframeAt(list, 1)
  assert.equal(next.length, 1)
  assert.equal(next[0].t, 0)
})

test('split hornea el valor de frontera en ambas mitades (sin salto en el corte)', () => {
  const map = { x: kfs }
  const { left, right } = splitKeyframeMap(map, 1)
  // La izquierda termina en el valor del corte…
  assert.equal(evaluateKeyframes(left?.x, 1, -1), 50)
  // …y la derecha empieza exactamente ahí, con tiempos re-basados a 0.
  assert.equal(evaluateKeyframes(right?.x, 0, -1), 50)
  assert.equal(evaluateKeyframes(right?.x, 1, -1), 100)
})

test('split de un mapa vacío devuelve undefined en ambos lados', () => {
  const { left, right } = splitKeyframeMap(undefined, 1)
  assert.equal(left, undefined)
  assert.equal(right, undefined)
})

test('shift tras un trim izquierdo desplaza los tiempos y hornea el nuevo borde', () => {
  const map = { x: kfs }
  const shifted = shiftKeyframeMap(map, 0.5)
  // El valor en el nuevo t=0 es el que había en t=0.5 (25).
  assert.equal(evaluateKeyframes(shifted?.x, 0, -1), 25)
  // El final no cambia.
  assert.equal(evaluateKeyframes(shifted?.x, 1.5, -1), 100)
})
