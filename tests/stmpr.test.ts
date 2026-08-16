/**
 * `.stmpr` archive safety.
 *
 * These cover the pure gatekeepers — path filtering and deep project validation —
 * which is where the previous version was weakest: `safePath` accepted anything
 * under `blobs/`, and `migrateProject` only checked that `clips` and `tracks` were
 * arrays, so an archive could carry NaN durations, unknown frame rates, duplicate
 * ids or clips pointing at tracks that do not exist.
 *
 * The zip-level behaviour (checksums, entry limits, rollback) needs a browser and
 * is covered by e2e/archive.spec.ts.
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import { safePath, validateProjectPayload } from '../src/export/stmpr.ts'
import { emptyProject } from '../src/state/store.ts'
import type { Project } from '../src/state/types.ts'

function baseProject(): Project {
  const project = emptyProject('archivo')
  project.assets = [
    { id: 'a1', kind: 'sequence', name: 'seq', frameCount: 2, frames: [
      { id: 'f1', blobId: 'b1', hold: 1, enabled: true },
      { id: 'f2', blobId: 'b2', hold: 1, enabled: true },
    ] },
  ]
  project.clips = [
    {
      id: 'c1',
      trackId: 'v1',
      kind: 'sequence',
      name: 'clip',
      start: 0,
      duration: 1,
      assetId: 'a1',
      fps: 12,
      speed: 1,
    },
  ]
  return project
}

// --------------------------------------------------------------- safePath

test('safePath acepta exactamente las rutas que escribimos', () => {
  assert.equal(safePath('manifest.json'), true)
  assert.equal(safePath('blobs/blob_1_abc'), true)
  assert.equal(safePath('thumbnails/asset_1.txt'), true)
})

test('safePath rechaza path traversal en todas sus formas', () => {
  for (const evil of [
    '../evil',
    'blobs/../../evil',
    '/etc/passwd',
    'blobs\\evil',
    'C:/Windows/system32',
    'blobs/..%2fevil'.replace('%2f', '/'),
  ]) {
    assert.equal(safePath(evil), false, evil)
  }
})

test('safePath rechaza rutas fuera de las carpetas conocidas', () => {
  assert.equal(safePath('payload.exe'), false)
  assert.equal(safePath('blobs'), false) // carpeta sin nombre de archivo
  assert.equal(safePath('thumbnails/x.png'), false) // sólo .txt
  assert.equal(safePath(''), false)
  assert.equal(safePath('a'.repeat(600)), false)
})

test('safePath rechaza NUL embebido', () => {
  assert.equal(safePath('blobs/ok\0.png'), false)
})

// --------------------------------------------------------------- payload

test('un proyecto coherente pasa la validación', () => {
  assert.equal(validateProjectPayload(baseProject()), null)
})

test('rechaza dimensiones no finitas o fuera de rango', () => {
  const nan = baseProject()
  nan.width = Number.NaN
  assert.ok(validateProjectPayload(nan)?.includes('no son números válidos'))

  const huge = baseProject()
  huge.width = 100000
  assert.ok(validateProjectPayload(huge)?.includes('fuera de rango'))

  const tiny = baseProject()
  tiny.height = 1
  assert.ok(validateProjectPayload(tiny)?.includes('fuera de rango'))
})

test('rechaza frame rates que el editor no puede reproducir', () => {
  const project = baseProject()
  project.fps = 999
  assert.ok(validateProjectPayload(project)?.includes('Frame rate no admitido'))
})

test('rechaza identificadores duplicados de pista, asset y clip', () => {
  const tracks = baseProject()
  tracks.tracks = [tracks.tracks[0], { ...tracks.tracks[0] }]
  assert.ok(validateProjectPayload(tracks)?.includes('pista duplicado'))

  const assets = baseProject()
  assets.assets = [assets.assets[0], { ...assets.assets[0] }]
  assert.ok(validateProjectPayload(assets)?.includes('asset duplicado'))

  const clips = baseProject()
  clips.clips = [clips.clips[0], { ...clips.clips[0] }]
  assert.ok(validateProjectPayload(clips)?.includes('clip duplicado'))
})

test('rechaza clips que apuntan a pistas o assets inexistentes', () => {
  const badTrack = baseProject()
  badTrack.clips[0].trackId = 'no-existe'
  assert.ok(validateProjectPayload(badTrack)?.includes('pista inexistente'))

  const badAsset = baseProject()
  badAsset.clips[0].assetId = 'no-existe'
  assert.ok(validateProjectPayload(badAsset)?.includes('asset inexistente'))
})

test('rechaza números no finitos en tiempos, duraciones y velocidad', () => {
  const start = baseProject()
  start.clips[0].start = Number.POSITIVE_INFINITY
  assert.ok(validateProjectPayload(start)?.includes('instante inválido'))

  const duration = baseProject()
  duration.clips[0].duration = Number.NaN
  assert.ok(validateProjectPayload(duration)?.includes('duración inválida'))

  const speed = baseProject()
  speed.clips[0].speed = 0
  assert.ok(validateProjectPayload(speed)?.includes('velocidad inválida'))

  const negative = baseProject()
  negative.clips[0].start = -5
  assert.ok(validateProjectPayload(negative)?.includes('instante inválido'))
})

test('rechaza frames sin blob y holds fuera de rango', () => {
  const noBlob = baseProject()
  noBlob.assets[0].frames![0].blobId = ''
  assert.ok(validateProjectPayload(noBlob)?.includes('frame sin blob'))

  const hold = baseProject()
  hold.assets[0].frames![0].hold = 0
  assert.ok(validateProjectPayload(hold)?.includes('hold fuera de rango'))

  const massive = baseProject()
  massive.assets[0].frames![0].hold = 100000
  assert.ok(validateProjectPayload(massive)?.includes('hold fuera de rango'))
})

test('rechaza duraciones de asset no finitas', () => {
  const project = baseProject()
  project.assets[0].duration = Number.NaN
  assert.ok(validateProjectPayload(project)?.includes('no es un número válido'))
})
