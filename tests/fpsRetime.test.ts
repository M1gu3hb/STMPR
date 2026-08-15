/**
 * FPS retiming through the real store: the demo regression the audit called out.
 * Runs in Node with a stub for the tiny DOM surface the store's imports touch.
 */

import test from 'node:test'
import assert from 'node:assert/strict'

// The store module chain imports the asset registry, which references browser
// globals lazily (never at module scope), so importing it in Node is safe.
import { emptyProject, projectDuration, useStore } from '../src/state/store.ts'
import type { MediaAsset } from '../src/state/types.ts'

function seedProject() {
  const project = emptyProject('FPS test')
  project.fps = 12
  const asset: MediaAsset = {
    id: 'a1',
    kind: 'sequence',
    name: 'seq',
    frames: Array.from({ length: 48 }, (_, i) => ({
      id: `f${i}`,
      blobId: `b${i}`,
      hold: 1,
      enabled: true,
    })),
    frameCount: 48,
  }
  project.assets = [asset]
  project.clips = [
    {
      id: 'c1',
      trackId: 'v1',
      kind: 'sequence',
      name: 'seq A',
      start: 0,
      duration: 4,
      assetId: 'a1',
      fps: 12,
      speed: 1,
      sourceTickOffset: 0,
    },
    {
      id: 'c2',
      trackId: 'v1',
      kind: 'sequence',
      name: 'seq B',
      start: 4,
      duration: 4,
      assetId: 'a1',
      fps: 12,
      speed: 1,
      sourceTickOffset: 0,
    },
    {
      id: 'fx',
      trackId: 'v3',
      kind: 'effect',
      name: 'impact',
      start: 2.25,
      duration: 0.6,
      effectId: 'impact',
      phaseOffsetSec: 0,
      sourceDurationSec: 0.6,
    },
    {
      id: 'mus',
      trackId: 'a1',
      kind: 'audio',
      name: 'music',
      start: 0,
      duration: 8,
      soundId: 'music-battle',
      sourceStartSec: 0,
    },
  ]
  useStore.getState().loadProject(project)
}

test('bajar de 12 a 6 FPS duplica duraciones, inicios y el total del proyecto', () => {
  seedProject()
  assert.equal(projectDuration(useStore.getState().project), 8)

  useStore.getState().setProjectFps(6)
  const p = useStore.getState().project

  const [a, b] = p.clips.filter((c) => c.kind === 'sequence')
  assert.equal(a.duration, 8) // 48 ticks a 6 fps
  assert.equal(b.start, 8) // el inicio escala: las escenas siguen contiguas
  assert.equal(b.duration, 8)

  const fx = p.clips.find((c) => c.id === 'fx')!
  assert.equal(fx.start, 4.5) // el golpe sigue en el mismo frame de la acción
  assert.ok(Math.abs(fx.duration - 1.2) < 1e-9)

  const mus = p.clips.find((c) => c.id === 'mus')!
  assert.equal(mus.duration, 16)

  assert.equal(projectDuration(p), 16)
})

test('volver a subir el FPS restaura la línea de tiempo original', () => {
  seedProject()
  useStore.getState().setProjectFps(6)
  useStore.getState().setProjectFps(12)
  const p = useStore.getState().project
  const [a, b] = p.clips.filter((c) => c.kind === 'sequence')
  assert.equal(a.duration, 4)
  assert.equal(b.start, 4)
  assert.equal(projectDuration(p), 8)
})

test('el retiming respeta el sourceTickOffset de un clip dividido', () => {
  seedProject()
  const p0 = useStore.getState().project
  // Simular un split: el clip B muestra la segunda mitad de la fuente.
  useStore.getState().loadProject({
    ...p0,
    clips: p0.clips.map((c) => (c.id === 'c2' ? { ...c, sourceTickOffset: 24, duration: 2 } : c)),
  })
  useStore.getState().setProjectFps(6)
  const b = useStore.getState().project.clips.find((c) => c.id === 'c2')!
  // 48 ticks totales - 24 de offset = 24 restantes → 4 s a 6 fps.
  assert.equal(b.duration, 4)
})

test('un proyecto vacío dura cero (nunca cinco segundos fantasma)', () => {
  useStore.getState().loadProject(emptyProject('vacío'))
  assert.equal(projectDuration(useStore.getState().project), 0)
})
