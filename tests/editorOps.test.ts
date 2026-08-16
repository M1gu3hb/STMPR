/**
 * Editor-pro store operations: dynamic tracks, markers, work area, multi-delete
 * with ripple, clipboard, gap closing and solo semantics.
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import { emptyProject, trackActive, useStore, videoTracksBottomUp } from '../src/state/store.ts'
import {
  clipboardCount,
  closeGapAt,
  copySelectedClips,
  duplicateSelectedClips,
  pasteClips,
} from '../src/state/actions.ts'
import type { Clip, Project } from '../src/state/types.ts'

function clip(partial: Partial<Clip>): Clip {
  return {
    id: partial.id ?? 'c',
    trackId: 'v1',
    kind: 'effect',
    name: 'fx',
    start: 0,
    duration: 1,
    effectId: 'impact',
    phaseOffsetSec: 0,
    sourceDurationSec: 1,
    ...partial,
  }
}

function load(clips: Clip[]): Project {
  const project = emptyProject('editor-ops')
  project.clips = clips
  useStore.getState().loadProject(project)
  return useStore.getState().project
}

// ------------------------------------------------------------------ tracks

test('addTrack crea pistas de vídeo arriba y de audio abajo, con undo', () => {
  load([])
  const before = useStore.getState().project.tracks.length
  const videoId = useStore.getState().addTrack('video')
  const audioId = useStore.getState().addTrack('audio')

  const tracks = useStore.getState().project.tracks
  assert.equal(tracks.length, before + 2)
  assert.equal(tracks[0].id, videoId) // vídeo nuevo: encima de todo
  assert.equal(tracks[tracks.length - 1].id, audioId) // audio nuevo: al final

  useStore.getState().undo()
  useStore.getState().undo()
  assert.equal(useStore.getState().project.tracks.length, before)
})

test('moveTrack no mezcla tipos: un vídeo nunca baja al bloque de audio', () => {
  load([])
  const tracks = useStore.getState().project.tracks
  const lastVideo = [...tracks].filter((t) => t.kind === 'video').pop()!
  useStore.getState().moveTrack(lastVideo.id, 1) // intentar bajar al bloque audio
  const after = useStore.getState().project.tracks
  assert.deepEqual(after.map((t) => t.id), tracks.map((t) => t.id))
})

test('removeTrack elimina sus clips pero se niega a dejar cero pistas del tipo', () => {
  load([clip({ id: 'c1', trackId: 'v2' })])
  useStore.getState().removeTrack('v2')
  let p = useStore.getState().project
  assert.equal(p.tracks.some((t) => t.id === 'v2'), false)
  assert.equal(p.clips.length, 0)

  // Quedan v3 y v1; eliminarlas una a una hasta la última, que debe negarse.
  useStore.getState().removeTrack('v3')
  useStore.getState().removeTrack('v1')
  p = useStore.getState().project
  assert.equal(p.tracks.filter((t) => t.kind === 'video').length, 1)
})

test('videoTracksBottomUp invierte el orden de la lista', () => {
  load([])
  const bottomUp = videoTracksBottomUp(useStore.getState().project)
  assert.deepEqual(bottomUp.map((t) => t.id), ['v1', 'v2', 'v3'])
})

test('solo: con una pista en solo, las demás del mismo tipo se apagan', () => {
  load([])
  useStore.getState().updateTrack('v2', { solo: true })
  const p = useStore.getState().project
  const v1 = p.tracks.find((t) => t.id === 'v1')!
  const v2 = p.tracks.find((t) => t.id === 'v2')!
  const a1 = p.tracks.find((t) => t.id === 'a1')!
  assert.equal(trackActive(p, v2), true)
  assert.equal(trackActive(p, v1), false)
  // El solo de vídeo no afecta al audio.
  assert.equal(trackActive(p, a1), true)
})

// ------------------------------------------------------------------ markers & work area

test('los marcadores se añaden ordenados y se eliminan por id', () => {
  load([])
  useStore.getState().addMarker(3, 'tres')
  useStore.getState().addMarker(1, 'uno')
  const markers = useStore.getState().project.markers ?? []
  assert.deepEqual(markers.map((m) => m.time), [1, 3])

  useStore.getState().removeMarker(markers[0].id)
  assert.equal((useStore.getState().project.markers ?? []).length, 1)
})

test('setWorkArea normaliza rangos invertidos y limpia rangos vacíos', () => {
  load([])
  useStore.getState().setWorkArea(4, 2)
  let p = useStore.getState().project
  assert.equal(p.inPoint, 2)
  assert.equal(p.outPoint, 4)

  useStore.getState().setWorkArea(3, 3)
  p = useStore.getState().project
  assert.equal(p.inPoint, undefined)
  assert.equal(p.outPoint, undefined)
})

// ------------------------------------------------------------------ delete / ripple / gap

test('removeClips con ripple desliza los clips posteriores para cerrar el corte', () => {
  load([
    clip({ id: 'a', start: 0, duration: 1 }),
    clip({ id: 'b', start: 1, duration: 1 }),
    clip({ id: 'c', start: 2, duration: 1 }),
  ])
  useStore.getState().removeClips(['b'], { ripple: true })
  const clips = useStore.getState().project.clips
  assert.deepEqual(
    clips.map((c) => [c.id, c.start]),
    [
      ['a', 0],
      ['c', 1],
    ],
  )
})

test('removeClips sin ripple deja el hueco', () => {
  load([
    clip({ id: 'a', start: 0, duration: 1 }),
    clip({ id: 'b', start: 1, duration: 1 }),
    clip({ id: 'c', start: 2, duration: 1 }),
  ])
  useStore.getState().removeClips(['b'])
  const c = useStore.getState().project.clips.find((x) => x.id === 'c')!
  assert.equal(c.start, 2)
})

test('closeGapAt cierra exactamente el hueco bajo el instante dado', () => {
  load([
    clip({ id: 'a', start: 0, duration: 1 }),
    clip({ id: 'c', start: 3, duration: 1 }),
  ])
  const ok = closeGapAt('v1', 2)
  assert.equal(ok, true)
  const c = useStore.getState().project.clips.find((x) => x.id === 'c')!
  assert.equal(c.start, 1)
})

test('closeGapAt es no-op sobre un clip o sin hueco', () => {
  load([clip({ id: 'a', start: 0, duration: 2 })])
  assert.equal(closeGapAt('v1', 1), false)
})

// ------------------------------------------------------------------ clipboard

test('copiar y pegar conserva el layout relativo y el effectSeed', () => {
  load([
    clip({ id: 'a', start: 1, duration: 1, effectSeed: 777 }),
    clip({ id: 'b', start: 2.5, duration: 0.5, effectSeed: 888 }),
  ])
  useStore.getState().selectClips(['a', 'b'])
  assert.equal(copySelectedClips(), 2)
  assert.equal(clipboardCount(), 2)

  const pasted = pasteClips(10)
  assert.equal(pasted, 2)
  const clips = useStore.getState().project.clips
  assert.equal(clips.length, 4)
  const pa = clips.find((c) => c.start === 10)!
  const pb = clips.find((c) => c.start === 11.5)!
  assert.ok(pa && pb)
  // Ids nuevos, semillas conservadas (duplicación exacta).
  assert.notEqual(pa.id, 'a')
  assert.equal(pa.effectSeed, 777)
  assert.equal(pb.effectSeed, 888)
})

test('duplicar desplaza la copia a la derecha por el propio span', () => {
  load([clip({ id: 'a', start: 2, duration: 1.5 })])
  useStore.getState().selectClips(['a'])
  assert.equal(duplicateSelectedClips(), 1)
  const clips = useStore.getState().project.clips
  assert.equal(clips.length, 2)
  assert.ok(clips.some((c) => Math.abs(c.start - 3.5) < 1e-9))
})
