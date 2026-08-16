/**
 * High-level editing actions.
 *
 * Both the timeline (drop) and the panels (the "+" buttons) funnel through here, so a
 * sound added by clicking behaves exactly like one added by dragging.
 */

import type { Clip, MediaAsset } from './types.ts'
import type { DragPayload } from './dragPayload.ts'
import { useStore, projectDuration, assetTicks, uid } from './store.ts'
import {
  makeAudioClip,
  makeEffectClip,
  makeImageClip,
  makeSequenceClip,
  makeTextClip,
  makeVideoClip,
} from './factories.ts'
import { SCENE_PRESETS } from '../presets/scenePresets.ts'
import { soundDuration } from '../audio/engine.ts'
import { transport } from './transport.ts'
import { findFreeStart } from '../core/time.ts'

/**
 * Where each kind of thing lands when the user has not aimed at a specific track.
 * Tracks are dynamic now, so the defaults are resolved by position, not by id:
 * media goes to the bottom video track (the base plate), overlays to the one above
 * it, effects to the top; sounds to the first audio track, music to the last.
 */
function defaultTrack(role: 'media' | 'overlay' | 'effect' | 'sound' | 'music'): string {
  const tracks = useStore.getState().project.tracks
  const video = tracks.filter((t) => t.kind === 'video')
  const audio = tracks.filter((t) => t.kind === 'audio')
  switch (role) {
    case 'media':
      return video[video.length - 1]?.id ?? tracks[0]?.id ?? 'v1'
    case 'overlay':
      return video[Math.max(0, video.length - 2)]?.id ?? video[0]?.id ?? 'v2'
    case 'effect':
      return video[0]?.id ?? 'v3'
    case 'sound':
      return audio[0]?.id ?? 'a2'
    case 'music':
      return audio[audio.length - 1]?.id ?? 'a1'
  }
}

function trackKind(trackId: string): 'video' | 'audio' {
  const track = useStore.getState().project.tracks.find((t) => t.id === trackId)
  if (track) return track.kind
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

  return [
    makeSequenceClip({
      assetId: asset.id,
      trackId,
      start,
      fps,
      ticks: assetTicks(asset),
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
  const { project } = store
  const at = time ?? transport.getTime()

  switch (payload.type) {
    case 'assets': {
      const selected = payload.assetIds
        .map((id) => project.assets.find((a) => a.id === id))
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
              ? defaultTrack('music')
              : defaultTrack('media')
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
      const target = trackId && trackKind(trackId) === 'video' ? trackId : defaultTrack('effect')
      const clip = makeEffectClip(payload.effectId, target, Math.max(0, at))
      store.addClip(clip)
      store.selectClip(clip.id)
      return
    }

    case 'sound': {
      const target = trackId && trackKind(trackId) === 'audio' ? trackId : defaultTrack('sound')
      const clip = makeAudioClip(payload.soundId, target, Math.max(0, at))
      clip.duration = soundDuration(clip)
      store.addClip(clip)
      store.selectClip(clip.id)
      return
    }

    case 'text': {
      const target = trackId && trackKind(trackId) === 'video' ? trackId : defaultTrack('overlay')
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

// ------------------------------------------------------------------ clipboard

/**
 * Internal clip clipboard. Module state, not the system clipboard: clips reference
 * assets by id, so they only make sense inside the session that owns them.
 */
let clipClipboard: Clip[] = []

export function copySelectedClips(): number {
  const { project, selectedClipIds } = useStore.getState()
  const clips = project.clips.filter((c) => selectedClipIds.includes(c.id))
  if (clips.length === 0) return 0
  // Deep-ish copy so later edits to the originals do not mutate the clipboard.
  clipClipboard = clips.map((c) => JSON.parse(JSON.stringify(c)) as Clip)
  return clips.length
}

export function cutSelectedClips(): number {
  const count = copySelectedClips()
  if (count > 0) {
    useStore.getState().removeClips(useStore.getState().selectedClipIds)
  }
  return count
}

export function clipboardCount(): number {
  return clipClipboard.length
}

/**
 * Pastes at `atTime`, preserving the clips' relative layout. Every clip gets a new
 * id; `effectSeed` is kept so a pasted effect is an exact copy, per the spec.
 * Clips whose track no longer exists land on the first compatible track.
 */
export function pasteClips(atTime?: number): number {
  if (clipClipboard.length === 0) return 0
  const store = useStore.getState()
  const { project } = store
  const at = Math.max(0, atTime ?? transport.getTime())

  const earliest = Math.min(...clipClipboard.map((c) => c.start))
  const pasted = clipClipboard.map((c) => {
    const trackExists = project.tracks.some((t) => t.id === c.trackId)
    const isAudio = c.kind === 'audio'
    const fallback = project.tracks.find((t) => t.kind === (isAudio ? 'audio' : 'video'))
    return {
      ...(JSON.parse(JSON.stringify(c)) as Clip),
      id: uid('clip'),
      start: at + (c.start - earliest),
      trackId: trackExists ? c.trackId : (fallback?.id ?? c.trackId),
    }
  })

  store.addClips(pasted)
  store.selectClips(pasted.map((c) => c.id))
  return pasted.length
}

/** Duplicates the selection in place, shifted right by its own span. */
export function duplicateSelectedClips(): number {
  const { project, selectedClipIds } = useStore.getState()
  const clips = project.clips.filter((c) => selectedClipIds.includes(c.id))
  if (clips.length === 0) return 0
  const span = Math.max(...clips.map((c) => c.start + c.duration)) - Math.min(...clips.map((c) => c.start))
  const copies = clips.map((c) => ({
    ...(JSON.parse(JSON.stringify(c)) as Clip),
    id: uid('clip'),
    start: c.start + span,
  }))
  const store = useStore.getState()
  store.addClips(copies)
  store.selectClips(copies.map((c) => c.id))
  return copies.length
}

/**
 * Closes the gap under `time` on `trackId`: every clip after the gap slides left
 * until the gap disappears. No-op when the playhead is over a clip.
 */
export function closeGapAt(trackId: string, time: number): boolean {
  const store = useStore.getState()
  const clips = store.project.clips
    .filter((c) => c.trackId === trackId)
    .sort((a, b) => a.start - b.start)

  let gapStart = 0
  let gapEnd = Infinity
  for (const clip of clips) {
    if (time >= clip.start && time < clip.start + clip.duration) return false
    if (clip.start + clip.duration <= time) gapStart = Math.max(gapStart, clip.start + clip.duration)
    if (clip.start > time) gapEnd = Math.min(gapEnd, clip.start)
  }
  if (!Number.isFinite(gapEnd) || gapEnd - gapStart < 1e-6) return false

  const shift = gapEnd - gapStart
  store.pushHistory()
  useStore.setState((s) => ({
    project: {
      ...s.project,
      clips: s.project.clips.map((c) =>
        c.trackId === trackId && c.start >= gapEnd - 1e-9 ? { ...c, start: c.start - shift } : c,
      ),
      modifiedAt: Date.now(),
    },
  }))
  return true
}

/** Adds every asset in the media bin selection to the timeline, in order. */
export function addSelectedAssets() {
  const { selectedAssetIds, project } = useStore.getState()
  const ids =
    selectedAssetIds.length > 0 ? selectedAssetIds : project.assets.slice(0, 1).map((a) => a.id)
  if (ids.length === 0) return
  addPayload({ type: 'assets', assetIds: ids })
}

/** Appends after everything already on the track, rather than at the playhead. */
export function appendAssetToTimeline(asset: MediaAsset) {
  const { project } = useStore.getState()
  const isAudio = asset.kind === 'audio'
  const track = isAudio ? defaultTrack('music') : defaultTrack('media')
  const end = project.clips
    .filter((c) => c.trackId === track)
    .reduce((max, c) => Math.max(max, c.start + c.duration), 0)
  addPayload({ type: 'assets', assetIds: [asset.id] }, track, end)
}

export function totalDuration(): number {
  return projectDuration(useStore.getState().project)
}
