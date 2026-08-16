/**
 * Media lifecycle regressions.
 *
 * `removeAsset()` used to call `assetRegistry.dispose(id)` *before* `pushHistory()`.
 * Undo then restored the serialisable state onto a runtime that no longer existed:
 * the object URL was revoked, the <video> was torn down and the AudioBuffer was
 * gone, so the "restored" clips rendered nothing. These tests pin the rule that
 * runtime media is only released once no undo or redo step can reach it.
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import { assetRegistry } from '../src/media/assetRegistry.ts'
import {
  emptyProject,
  reachableAssetIds,
  releaseUnreachableRuntimes,
  useStore,
} from '../src/state/store.ts'
import type { MediaAsset, Project } from '../src/state/types.ts'

/** Minimal stand-in for the bits of <video> that dispose() touches. */
function fakeVideo() {
  const calls = { pause: 0, load: 0, removeAttribute: 0 }
  return {
    element: {
      pause: () => {
        calls.pause++
      },
      load: () => {
        calls.load++
      },
      removeAttribute: () => {
        calls.removeAttribute++
      },
    } as unknown as HTMLVideoElement,
    calls,
  }
}

function videoAsset(id: string, name: string): MediaAsset {
  return { id, kind: 'video', name, frameCount: 1, duration: 4, blobId: `${id}_blob` }
}

function projectWith(assets: MediaAsset[]): Project {
  const project = emptyProject('lifecycle')
  project.assets = assets
  project.clips = assets.map((asset, i) => ({
    id: `clip_${asset.id}`,
    trackId: 'v1',
    kind: 'video' as const,
    name: asset.name,
    start: i * 4,
    duration: 4,
    assetId: asset.id,
    sourceStartSec: 0,
    speed: 1,
  }))
  return project
}

test('eliminar un asset NO destruye su runtime mientras el undo pueda restaurarlo', () => {
  const asset = videoAsset('a_keep', 'Toma A')
  useStore.getState().loadProject(projectWith([asset]))
  const { element } = fakeVideo()
  assetRegistry.setVideo(asset.id, element)

  useStore.getState().removeAsset(asset.id)

  // El asset ya no está en el proyecto…
  assert.equal(useStore.getState().project.assets.length, 0)
  assert.equal(useStore.getState().project.clips.length, 0)
  // …pero sigue siendo alcanzable desde el historial, así que el runtime vive.
  assert.equal(assetRegistry.getVideo(asset.id) !== undefined, true)
})

test('deshacer tras eliminar un asset recupera el asset, sus clips y su runtime', () => {
  const asset = videoAsset('a_undo', 'Toma B')
  useStore.getState().loadProject(projectWith([asset]))
  const { element } = fakeVideo()
  assetRegistry.setVideo(asset.id, element)

  useStore.getState().removeAsset(asset.id)
  useStore.getState().undo()

  const project = useStore.getState().project
  assert.equal(project.assets.length, 1)
  assert.equal(project.assets[0].id, asset.id)
  assert.equal(project.clips.length, 1)
  assert.equal(project.clips[0].assetId, asset.id)
  // El runtime nunca se soltó, así que el clip restaurado sí puede pintar.
  assert.equal(assetRegistry.getVideo(asset.id) !== undefined, true)
})

test('rehacer vuelve a quitar el asset sin perder el runtime (redo sigue alcanzándolo)', () => {
  const asset = videoAsset('a_redo', 'Toma C')
  useStore.getState().loadProject(projectWith([asset]))
  assetRegistry.setVideo(asset.id, fakeVideo().element)

  useStore.getState().removeAsset(asset.id)
  useStore.getState().undo()
  useStore.getState().redo()

  assert.equal(useStore.getState().project.assets.length, 0)
  assert.equal(assetRegistry.getVideo(asset.id) !== undefined, true)
})

test('reachableAssetIds ve el proyecto, el pasado y el futuro', () => {
  const a = videoAsset('a_reach_1', 'A')
  const b = videoAsset('a_reach_2', 'B')
  useStore.getState().loadProject(projectWith([a, b]))
  useStore.getState().removeAsset(b.id)

  const state = useStore.getState()
  const reachable = reachableAssetIds(state)
  assert.equal(reachable.has(a.id), true)
  // b sólo existe en `past`, y aun así cuenta como vivo.
  assert.equal(reachable.has(b.id), true)
})

test('cargar otro proyecto sí libera el runtime que ya nadie puede alcanzar', () => {
  const asset = videoAsset('a_drop', 'Toma D')
  useStore.getState().loadProject(projectWith([asset]))
  const { element, calls } = fakeVideo()
  assetRegistry.setVideo(asset.id, element)

  // loadProject limpia past/future: nada puede volver a este asset.
  useStore.getState().loadProject(emptyProject('otro'))

  assert.equal(assetRegistry.getVideo(asset.id), undefined)
  assert.equal(calls.pause, 1)
})

test('releaseUnreachableRuntimes conserva lo alcanzable y suelta lo demás', () => {
  const kept = videoAsset('a_alive', 'Viva')
  const orphan = videoAsset('a_orphan', 'Huérfana')
  useStore.getState().loadProject(projectWith([kept]))
  assetRegistry.setVideo(kept.id, fakeVideo().element)
  assetRegistry.setVideo(orphan.id, fakeVideo().element)

  releaseUnreachableRuntimes(useStore.getState())

  assert.equal(assetRegistry.getVideo(kept.id) !== undefined, true)
  assert.equal(assetRegistry.getVideo(orphan.id), undefined)
})
