/** Export geometry and budgeting: fit maths, range clamping, memory estimates. */

import test from 'node:test'
import assert from 'node:assert/strict'

import { estimateExportMemory, fitRect, normaliseRange } from '../src/export/exportGeometry.ts'
import { emptyProject } from '../src/state/store.ts'

test('contain de 16:9 dentro de 9:16 deja barras arriba y abajo', () => {
  const r = fitRect(1280, 720, 1080, 1920, 'contain')
  assert.equal(r.dw, 1080)
  assert.ok(Math.abs(r.dh - 607.5) < 0.1)
  assert.equal(r.dx, 0)
  assert.ok(r.dy > 600) // centrado verticalmente
})

test('cover de 16:9 dentro de 9:16 recorta los lados', () => {
  const r = fitRect(1280, 720, 1080, 1920, 'cover')
  assert.equal(r.dh, 1920)
  assert.ok(r.dw > 3400)
  assert.ok(r.dx < 0) // sobresale por los lados
})

test('stretch llena el destino ignorando el aspecto', () => {
  assert.deepEqual(fitRect(1280, 720, 500, 500, 'stretch'), { dx: 0, dy: 0, dw: 500, dh: 500 })
})

test('aspectos iguales producen el mismo rect con contain y cover', () => {
  const a = fitRect(1280, 720, 1920, 1080, 'contain')
  const b = fitRect(1280, 720, 1920, 1080, 'cover')
  assert.deepEqual(a, b)
})

test('normaliseRange usa el rango in/out sólo cuando existe y se pide', () => {
  const p = emptyProject('r')
  assert.deepEqual(normaliseRange(p, 10, true), { start: 0, end: 10 })

  p.inPoint = 2
  p.outPoint = 6
  assert.deepEqual(normaliseRange(p, 10, true), { start: 2, end: 6 })
  assert.deepEqual(normaliseRange(p, 10, false), { start: 0, end: 10 })
})

test('normaliseRange acota el rango a la duración del proyecto', () => {
  const p = emptyProject('r')
  p.inPoint = 2
  p.outPoint = 50
  const r = normaliseRange(p, 10, true)
  assert.equal(r.start, 2)
  assert.equal(r.end, 10)
})

test('la estimación de memoria crece con la resolución y cae con streaming', () => {
  const base = {
    projectWidth: 1280,
    projectHeight: 720,
    outWidth: 1920,
    outHeight: 1080,
    seconds: 30,
    fps: 24,
    bitrate: 16_000_000,
    includeAudio: true,
    streaming: false,
  }
  const hd = estimateExportMemory(base)
  const uhd = estimateExportMemory({ ...base, outWidth: 3840, outHeight: 2160, bitrate: 64_000_000 })
  const streamed = estimateExportMemory({ ...base, streaming: true })

  assert.ok(uhd.bytes > hd.bytes)
  assert.ok(streamed.bytes < hd.bytes)
  assert.match(hd.label, /MB|GB/)
})

test('una exportación descomunal se marca para rechazo', () => {
  const monster = estimateExportMemory({
    projectWidth: 3840,
    projectHeight: 2160,
    outWidth: 7680,
    outHeight: 4320,
    seconds: 600,
    fps: 30,
    bitrate: 80_000_000,
    includeAudio: true,
    streaming: false,
  })
  assert.equal(monster.reject, true)
})
