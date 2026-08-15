/**
 * High-level editing actions.
 *
 * Both the timeline (drop) and the panels (the "+" buttons) funnel through here, so a
 * sound added by clicking behaves exactly like one added by dragging.
 */

import type { Clip, MediaAsset } from './types'
import type { DragPayload } from './dragPayload'
import { useStore, projectDuration } from './store'
import {
  makeAudioClip,
  makeEffectClip,
  makeImageClip,
  makeSequenceClip,
  makeTextClip,
  makeVideoClip,
} from './factories'
import { assetRegistry } from '../media/assetRegistry'
import { SCENE_PRESETS } from '../presets/scenePresets'
import { soundDuration } from '../audio/engine'
import { transport } from './transport'
import { findFreeStart } from '../core/time'

/** Where each kind of thing lands when the user has not aimed at a specific track. */
const DEFAULT_TRACKS = {
  media: 'v1',
  overlay: 'v2',
  effect: 'v3',
  sound: 'a2',
  music: 'a1',
} as const

function trackKind(trackId: string): 'video' | 'audio' {
  return trackId.startsWith('a') ? 'audio' : 'video'
}

/** First moment on `trackId` at or after `from` where a clip of `duration` fits. */
function findFreeSlot(trackId: string, from: number, duration: number): number {
  const { clips } = useStore.getState().project
  return findFreeStart(
    clips.filter((c) => c.trackId === trackId),
    from,
    duration,
  )
}

export function buildClipsFromAsset(
  asset: MediaAsset,
  trackId: string,
  start: number,
  fps: number,
): Clip[] {
  if (asset.kind === 'audio') {
    return [
      {
        ...makeAudioClip('', trackId, start),
        assetId: asset.id,
        soundId: undefined,
        name: asset.name,
        duration: asset.duration ?? 2,
      },
    ]
  }
  if (asset.kind === 'video') {
    return [
      makeVideoClip({
        assetId: asset.id,
        trackId,
        start,
        name: asset.name,
        duration: asset.duration ?? 4,
      }),
    ]
  }
  if (asset.kind === 'image') {
    return [makeImageClip({ assetId: asset.id, trackId, start, name: asset.name })]
  }

  const frameCount = assetRegistry.frameCount(asset.id) || asset.frameCount
  return [
    makeSequenceClip({
      assetId: asset.id,
      trackId,
      start,
      fps,
      frameCount,
      name: asset.name,
    }),
  ]
}

/**
 * Turns a drag payload into clips and adds them.
 * `trackId` and `time` are hints — both are corrected when they do not make sense
 * (audio dropped on a video track, a clip dropped on top of another).
 */
export function addPayload(payload: DragPayload, trackId?: string, time?: number) {
  const store = useStore.getState()
  const { project, assets } = store
  const at = time ?? transport.getTime()

  switch (payload.type) {
    case 'assets': {
      const selected = payload.assetIds
        .map((id) => assets.find((a) => a.id === id))
        .filter((a): a is MediaAsset => Boolean(a))
      if (selected.length === 0) return

      const clips: Clip[] = []
      let cursor = at
      for (const asset of selected) {
        const isAudio = asset.kind === 'audio'
        const target =
          trackId && trackKind(trackId) === (isAudio ? 'audio' : 'video')
            ? trackId
            : isAudio
              ? DEFAULT_TRACKS.music
              : DEFAULT_TRACKS.media
        const built = buildClipsFromAsset(asset, target, cursor, project.fps)
        const start = findFreeSlot(target, cursor, built[0].duration)
        built[0].start = start
        clips.push(...built)
        // Lay multiple selected assets back to back — that is the stop-motion flow.
        cursor = start + built[0].duration
      }
      store.addClips(clips)
      store.selectClip(clips[clips.length - 1].id)
      return
    }

    case 'effect': {
      const target = trackId && trackKind(trackId) === 'video' ? trackId : DEFAULT_TRACKS.effect
      const clip = makeEffectClip(payload.effectId, target, Math.max(0, at))
      store.addClip(clip)
      store.selectClip(clip.id)
      return
    }

    case 'sound': {
      const target = trackId && trackKind(trackId) === 'audio' ? trackId : DEFAULT_TRACKS.sound
      const clip = makeAudioClip(payload.soundId, target, Math.max(0, at))
      clip.duration = soundDuration(clip)
      store.addClip(clip)
      store.selectClip(clip.id)
      return
    }

    case 'text': {
      const target = trackId && trackKind(trackId) === 'video' ? trackId : DEFAULT_TRACKS.overlay
      const clip = makeTextClip(payload.presetId, payload.content, target, Math.max(0, at))
      store.addClip(clip)
      store.selectClip(clip.id)
      return
    }

    case 'preset': {
      const preset = SCENE_PRESETS.find((p) => p.id === payload.presetId)
      if (!preset) return
      const clips = preset.build(Math.max(0, at))
      store.addClips(clips)
      store.selectClip(clips[0].id)
      store.showToast(`Preset "${preset.name}" añadido en ${at.toFixed(1)}s`)
      return
    }
  }
}

/** Adds every asset in the media bin selection to the timeline, in order. */
export function addSelectedAssets() {
  const { selectedAssetIds, assets } = useStore.getState()
  const ids = selectedAssetIds.length > 0 ? selectedAssetIds : assets.slice(0, 1).map((a) => a.id)
  if (ids.length === 0) return
  addPayload({ type: 'assets', assetIds: ids })
}

/** Appends after everything already on the track, rather than at the playhead. */
export function appendAssetToTimeline(asset: MediaAsset) {
  const { project } = useStore.getState()
  const isAudio = asset.kind === 'audio'
  const track = isAudio ? DEFAULT_TRACKS.music : DEFAULT_TRACKS.media
  const end = project.clips
    .filter((c) => c.trackId === track)
    .reduce((max, c) => Math.max(max, c.start + c.duration), 0)
  addPayload({ type: 'assets', assetIds: [asset.id] }, track, end)
}

export function totalDuration(): number {
  return projectDuration(useStore.getState().project)
}
