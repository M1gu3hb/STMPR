import { create } from 'zustand'
import type {
  Clip,
  FrameItem,
  MediaAsset,
  MissingMedia,
  Project,
  SidebarSection,
  Track,
} from './types.ts'
import { PROJECT_SCHEMA_VERSION } from './types.ts'
import { assetRegistry } from '../media/assetRegistry.ts'
import { disposeVideoDecoder } from '../media/videoDecoder.ts'
import { clearChromaCache, dropChromaCache } from '../ai-tools/chromaKey.ts'
import { splitSourceOffsets, totalTicks } from '../core/time.ts'
import type { SourceLimits } from './clipOps.ts'
import { splitKeyframeMap } from './keyframes.ts'

/** Drawing tools the preview overlay can arm. */
export type MaskTool =
  | 'off'
  | 'rect'
  | 'ellipse'
  | 'polygon'
  | 'brush'
  | 'erase'
  | 'gc-rect'
  | 'gc-fg'
  | 'gc-bg'
  | 'track-region'

export interface GcDraft {
  rect: { x: number; y: number; w: number; h: number } | null
  strokes: { points: number[]; radius: number; kind: 'fg' | 'bg' }[]
}
import {
  avRange,
  avSourceTime,
  retimeAvClip,
  retimeSequenceClip,
  sequenceTickAt,
  splitAvRange,
  splitSequenceRange,
} from './sourceRange.ts'

const HISTORY_LIMIT = 60

export const DEFAULT_TRACKS: Track[] = [
  { id: 'v3', name: 'VIDEO 3 — Efectos', kind: 'video', muted: false, hidden: false, locked: false },
  { id: 'v2', name: 'VIDEO 2 — Overlays', kind: 'video', muted: false, hidden: false, locked: false },
  { id: 'v1', name: 'VIDEO 1 — Stop Motion', kind: 'video', muted: false, hidden: false, locked: false },
  { id: 'a2', name: 'AUDIO 2 — Efectos', kind: 'audio', muted: false, hidden: false, locked: false },
  { id: 'a1', name: 'AUDIO 1 — Música', kind: 'audio', muted: false, hidden: false, locked: false },
]

/**
 * Video tracks render bottom-up: the LAST video track in the display list is the
 * base plate and the first composites on top. Tracks are dynamic, so the order is
 * derived from the project, not from a hardcoded id list.
 */
export function videoTracksBottomUp(project: Project): Track[] {
  return project.tracks.filter((t) => t.kind === 'video').reverse()
}

/**
 * Solo semantics per kind: when any track of a kind is solo, only solo tracks of
 * that kind are visible/audible.
 */
export function trackActive(project: Project, track: Track): boolean {
  const peers = project.tracks.filter((t) => t.kind === track.kind)
  const anySolo = peers.some((t) => t.solo)
  if (track.kind === 'video') {
    if (track.hidden) return false
    return anySolo ? Boolean(track.solo) : true
  }
  if (track.muted) return false
  return anySolo ? Boolean(track.solo) : true
}

let counter = 0
export function uid(prefix = 'id'): string {
  counter += 1
  return `${prefix}_${counter.toString(36)}_${Math.random().toString(36).slice(2, 9)}`
}

export function emptyProject(name = 'Proyecto sin título'): Project {
  const now = Date.now()
  return {
    id: uid('proj'),
    schemaVersion: PROJECT_SCHEMA_VERSION,
    name,
    width: 1280,
    height: 720,
    fps: 12,
    tracks: DEFAULT_TRACKS.map((t) => ({ ...t })),
    clips: [],
    assets: [],
    createdAt: now,
    modifiedAt: now,
  }
}

/**
 * Ticks (hold-expanded frames) of a sequence asset — frames[] assets honour holds
 * and disabled frames; built-in provider assets count their rendered frames.
 */
export function assetTicks(asset: MediaAsset | undefined): number {
  if (!asset) return 0
  if (asset.frames) return totalTicks(asset.frames)
  if (assetRegistry.hasProvider(asset.id)) return assetRegistry.providerFrameCount(asset.id)
  return asset.frameCount
}

export function findAsset(project: Project, assetId: string | undefined): MediaAsset | undefined {
  return assetId ? project.assets.find((a) => a.id === assetId) : undefined
}

interface StoreState {
  project: Project
  section: SidebarSection
  selectedClipId: string | null
  /** Multi-selection; `selectedClipId` is always its last element (or null). */
  selectedClipIds: string[]
  selectedAssetIds: string[]
  /** Frame-strip selection (frame item ids) for the granular editor. */
  selectedFrameIds: string[]
  /** Asset whose frames the strip is showing, or null for auto (selected clip). */
  frameEditorAssetId: string | null
  /** Horizontal timeline zoom, in pixels per second. */
  pixelsPerSecond: number
  past: Project[]
  future: Project[]
  toast: string | null
  /** Blobs this project references that are not in storage. Empty = intact. */
  missingMedia: MissingMedia[]
  setMissingMedia: (missing: MissingMedia[]) => void
  /** Capture studio modal visibility (UI state, not project state). */
  captureOpen: boolean
  setCaptureOpen: (open: boolean) => void

  // history
  pushHistory: () => void
  undo: () => void
  redo: () => void

  // project
  setSection: (section: SidebarSection) => void
  setProjectFps: (fps: number) => void
  renameProject: (name: string) => void
  loadProject: (project: Project) => void
  newProject: () => void
  setPixelsPerSecond: (pps: number) => void
  showToast: (message: string | null) => void

  // clips
  addClip: (clip: Clip) => void
  addClips: (clips: Clip[]) => void
  updateClip: (id: string, patch: Partial<Clip>) => void
  removeClip: (id: string) => void
  /** Removes several clips in one history step; ripple closes the gaps left behind. */
  removeClips: (ids: string[], options?: { ripple?: boolean }) => void
  splitClipAt: (time: number) => void
  selectClip: (id: string | null) => void
  selectClips: (ids: string[]) => void
  toggleClipSelection: (id: string) => void

  // tracks
  addTrack: (kind: Track['kind'], name?: string, extra?: Partial<Track>) => string
  updateTrack: (id: string, patch: Partial<Track>) => void
  moveTrack: (id: string, direction: -1 | 1) => void
  removeTrack: (id: string) => void

  // markers & work area
  addMarker: (time: number, name?: string) => void
  removeMarker: (id: string) => void
  setWorkArea: (inPoint: number | undefined, outPoint: number | undefined) => void

  // UI-only playback loop toggle (not serialised)
  loopPlayback: boolean
  setLoopPlayback: (loop: boolean) => void
  snapEnabled: boolean
  setSnapEnabled: (snap: boolean) => void

  /** Armed drawing tool for the preview overlay (masks / GrabCut / tracking). */
  maskTool: MaskTool
  setMaskTool: (tool: MaskTool) => void
  /** GrabCut working draft (rect + refine strokes), cleared on apply. */
  gcDraft: GcDraft
  setGcDraft: (draft: GcDraft | ((d: GcDraft) => GcDraft)) => void
  /** Tracking region draft. */
  trackRegion: { x: number; y: number; w: number; h: number } | null
  setTrackRegion: (region: { x: number; y: number; w: number; h: number } | null) => void

  // assets
  addAssets: (assets: MediaAsset[]) => void
  removeAsset: (id: string) => void
  updateAsset: (id: string, patch: Partial<MediaAsset>) => void
  toggleAssetSelection: (id: string, additive: boolean) => void
  clearAssetSelection: () => void

  // frame items (granular editor)
  setFrameEditorAsset: (assetId: string | null) => void
  selectFrames: (ids: string[]) => void
  updateFrames: (assetId: string, updater: (frames: FrameItem[]) => FrameItem[]) => void
}

export const useStore = create<StoreState>((set, get) => ({
  project: emptyProject(),
  section: 'media',
  selectedClipId: null,
  selectedClipIds: [],
  selectedAssetIds: [],
  loopPlayback: false,
  setLoopPlayback: (loop) => set({ loopPlayback: loop }),
  snapEnabled: true,
  setSnapEnabled: (snap) => set({ snapEnabled: snap }),
  maskTool: 'off',
  setMaskTool: (tool) => set({ maskTool: tool }),
  gcDraft: { rect: null, strokes: [] },
  setGcDraft: (draft) =>
    set((s) => ({ gcDraft: typeof draft === 'function' ? draft(s.gcDraft) : draft })),
  trackRegion: null,
  setTrackRegion: (region) => set({ trackRegion: region }),
  selectedFrameIds: [],
  frameEditorAssetId: null,
  pixelsPerSecond: 90,
  past: [],
  future: [],
  toast: null,
  missingMedia: [],
  setMissingMedia: (missing) => set({ missingMedia: missing }),
  captureOpen: false,
  setCaptureOpen: (open) => set({ captureOpen: open }),

  pushHistory: () =>
    set((s) => ({
      past: [...s.past, s.project].slice(-HISTORY_LIMIT),
      future: [],
    })),

  undo: () =>
    set((s) => {
      if (s.past.length === 0) return s
      const previous = s.past[s.past.length - 1]
      const selectedClipIds = s.selectedClipIds.filter((id) =>
        previous.clips.some((c) => c.id === id),
      )
      return {
        past: s.past.slice(0, -1),
        project: previous,
        future: [s.project, ...s.future].slice(0, HISTORY_LIMIT),
        selectedClipIds,
        selectedClipId: selectedClipIds[selectedClipIds.length - 1] ?? null,
      }
    }),

  redo: () =>
    set((s) => {
      if (s.future.length === 0) return s
      const next = s.future[0]
      const selectedClipIds = s.selectedClipIds.filter((id) =>
        next.clips.some((c) => c.id === id),
      )
      return {
        past: [...s.past, s.project].slice(-HISTORY_LIMIT),
        project: next,
        future: s.future.slice(1),
        selectedClipIds,
        selectedClipId: selectedClipIds[selectedClipIds.length - 1] ?? null,
      }
    }),

  setSection: (section) => set({ section }),

  setProjectFps: (fps) => {
    const oldFps = get().project.fps
    if (fps === oldFps) return
    get().pushHistory()
    // Master tick N moves from N/oldFps to N/newFps — every timeline position
    // scales by this factor, which keeps effects and sound on their visual beats
    // and makes the timeline agree with the panel's estimate.
    const factor = oldFps / fps
    set((s) => ({
      project: touch({
        ...s.project,
        fps,
        clips: s.project.clips.map((c) => {
          const start = c.start * factor
          if (c.kind === 'sequence' && c.assetId) {
            // The source window is untouched; only its playback rate changes, so a
            // split clip keeps exactly the ticks it was showing.
            const ticks = assetTicks(findAsset(s.project, c.assetId))
            return { ...retimeSequenceClip(c, fps, ticks), start }
          }
          if (c.kind === 'effect') {
            return {
              ...c,
              start,
              duration: c.duration * factor,
              phaseOffsetSec: (c.phaseOffsetSec ?? 0) * factor,
              sourceDurationSec:
                c.sourceDurationSec !== undefined ? c.sourceDurationSec * factor : undefined,
            }
          }
          if (c.kind === 'audio' && c.assetId) {
            // Recorded audio has a real length: stretching its slot would either
            // silence-pad or loop it. Keep the range, move the beat.
            return { ...c, start }
          }
          if (c.kind === 'audio' || c.kind === 'text' || c.kind === 'image') {
            // Synthesised beds and titles are generated to fit, so they stretch.
            return { ...c, start, duration: c.duration * factor }
          }
          // Real-time video footage keeps its natural duration.
          return { ...c, start }
        }),
      }),
    }))
  },

  renameProject: (name) => set((s) => ({ project: touch({ ...s.project, name }) })),

  loadProject: (project) => {
    set({
      project,
      past: [],
      future: [],
      selectedClipId: null,
      selectedClipIds: [],
      selectedAssetIds: [],
      selectedFrameIds: [],
      frameEditorAssetId: null,
      missingMedia: [],
    })
    // The previous project's history is gone, so its media is unreachable.
    clearChromaCache()
    releaseUnreachableRuntimes(get())
  },

  newProject: () => {
    get().pushHistory()
    set((s) => ({
      project: { ...emptyProject('Proyecto sin título'), fps: s.project.fps },
      selectedClipId: null,
      selectedClipIds: [],
      selectedAssetIds: [],
      selectedFrameIds: [],
      frameEditorAssetId: null,
    }))
  },

  setPixelsPerSecond: (pps) => set({ pixelsPerSecond: Math.max(14, Math.min(420, pps)) }),

  showToast: (message) => set({ toast: message }),

  addClip: (clip) => {
    get().pushHistory()
    set((s) => ({ project: touch({ ...s.project, clips: [...s.project.clips, clip] }) }))
  },

  addClips: (clips) => {
    if (clips.length === 0) return
    get().pushHistory()
    set((s) => ({ project: touch({ ...s.project, clips: [...s.project.clips, ...clips] }) }))
  },

  updateClip: (id, patch) =>
    set((s) => ({
      project: touch({
        ...s.project,
        clips: s.project.clips.map((c) => (c.id === id ? { ...c, ...patch } : c)),
      }),
    })),

  removeClip: (id) => {
    get().removeClips([id])
  },

  removeClips: (ids, options = {}) => {
    if (ids.length === 0) return
    get().pushHistory()
    set((s) => {
      const doomed = new Set(ids)
      const removed = s.project.clips.filter((c) => doomed.has(c.id))
      let clips = s.project.clips.filter((c) => !doomed.has(c.id))

      if (options.ripple) {
        // Per track: everything after a removed clip slides left by its duration,
        // so the cut closes instead of leaving a hole.
        for (const gone of [...removed].sort((a, b) => b.start - a.start)) {
          clips = clips.map((c) =>
            c.trackId === gone.trackId && c.start >= gone.start + gone.duration - 1e-9
              ? { ...c, start: Math.max(gone.start, c.start - gone.duration) }
              : c,
          )
        }
      }

      const selectedClipIds = s.selectedClipIds.filter((cid) => !doomed.has(cid))
      return {
        project: touch({ ...s.project, clips }),
        selectedClipIds,
        selectedClipId: selectedClipIds[selectedClipIds.length - 1] ?? null,
      }
    })
  },

  splitClipAt: (time) => {
    const { selectedClipId, project } = get()
    const clip = project.clips.find((c) => c.id === selectedClipId)
    if (!clip) return
    // Refuse degenerate splits — a sub-frame sliver is never what the user meant.
    if (time <= clip.start + 0.05 || time >= clip.start + clip.duration - 0.05) return

    get().pushHistory()
    const leftDuration = time - clip.start
    let left: Clip = { ...clip, duration: leftDuration }
    // The right half continues from where the left half stops — real source
    // offsets per clip kind, not a restart.
    let right: Clip = {
      ...clip,
      ...splitSourceOffsets(clip, leftDuration),
      id: uid('clip'),
      start: time,
      duration: clip.duration - leftDuration,
      name: `${clip.name} (2)`,
    }

    // Asset-backed clips also get a *pinned span*: without it, the next frame edit
    // would grow both halves back to "offset → end of asset" and overlap them.
    if (clip.kind === 'sequence' && clip.assetId) {
      const ticks = assetTicks(findAsset(project, clip.assetId))
      const split = splitSequenceRange(clip, leftDuration, ticks)
      left = { ...left, ...split.left }
      right = { ...right, ...split.right }
    } else if ((clip.kind === 'video' || clip.kind === 'audio') && clip.assetId) {
      const seconds = assetSeconds(project, clip.assetId)
      const split = splitAvRange(clip, leftDuration, seconds)
      left = { ...left, ...split.left }
      right = { ...right, ...split.right }
    }
    if (clip.kind === 'effect') {
      const total = clip.sourceDurationSec ?? clip.duration + (clip.phaseOffsetSec ?? 0)
      left.sourceDurationSec = total
      right.sourceDurationSec = total
    }
    // Fades belong to the outer edges of the original clip, not to the cut.
    if (clip.kind === 'audio') {
      left.fadeOut = 0
      right.fadeIn = 0
    }

    // Keyframes: bake the boundary value into both halves so nothing jumps.
    if (clip.keyframes) {
      const kf = splitKeyframeMap(clip.keyframes, leftDuration)
      left.keyframes = kf.left
      right.keyframes = kf.right
    }

    set((s) => ({
      project: touch({
        ...s.project,
        clips: s.project.clips.flatMap((c) => (c.id === clip.id ? [left, right] : [c])),
      }),
      selectedClipId: left.id,
      selectedClipIds: [left.id],
    }))
  },

  selectClip: (id) => set({ selectedClipId: id, selectedClipIds: id ? [id] : [] }),

  selectClips: (ids) =>
    set({ selectedClipIds: ids, selectedClipId: ids[ids.length - 1] ?? null }),

  toggleClipSelection: (id) =>
    set((s) => {
      const ids = s.selectedClipIds.includes(id)
        ? s.selectedClipIds.filter((c) => c !== id)
        : [...s.selectedClipIds, id]
      return { selectedClipIds: ids, selectedClipId: ids[ids.length - 1] ?? null }
    }),

  // ------------------------------------------------------------- tracks

  addTrack: (kind, name, extra = {}) => {
    get().pushHistory()
    const id = uid('trk')
    const count = get().project.tracks.filter((t) => t.kind === kind).length
    const track: Track = {
      id,
      name: name ?? (kind === 'video' ? `VIDEO ${count + 1}` : `AUDIO ${count + 1}`),
      kind,
      muted: false,
      hidden: false,
      locked: false,
      ...extra,
    }
    set((s) => {
      // New video tracks go on top (they composite last); audio tracks at the bottom.
      const tracks =
        kind === 'video' ? [track, ...s.project.tracks] : [...s.project.tracks, track]
      return { project: touch({ ...s.project, tracks }) }
    })
    return id
  },

  updateTrack: (id, patch) =>
    set((s) => ({
      project: touch({
        ...s.project,
        tracks: s.project.tracks.map((t) => (t.id === id ? { ...t, ...patch } : t)),
      }),
    })),

  moveTrack: (id, direction) => {
    get().pushHistory()
    set((s) => {
      const tracks = [...s.project.tracks]
      const index = tracks.findIndex((t) => t.id === id)
      const target = index + direction
      if (index < 0 || target < 0 || target >= tracks.length) return s
      // Keep the video block above the audio block: reordering never interleaves kinds.
      if (tracks[index].kind !== tracks[target].kind) return s
      ;[tracks[index], tracks[target]] = [tracks[target], tracks[index]]
      return { project: touch({ ...s.project, tracks }) }
    })
  },

  removeTrack: (id) => {
    get().pushHistory()
    set((s) => {
      const track = s.project.tracks.find((t) => t.id === id)
      if (!track) return s
      // The last track of a kind stays: clips of that kind need somewhere to live.
      if (s.project.tracks.filter((t) => t.kind === track.kind).length <= 1) return s
      const doomedClips = new Set(
        s.project.clips.filter((c) => c.trackId === id).map((c) => c.id),
      )
      const selectedClipIds = s.selectedClipIds.filter((cid) => !doomedClips.has(cid))
      return {
        project: touch({
          ...s.project,
          tracks: s.project.tracks.filter((t) => t.id !== id),
          clips: s.project.clips.filter((c) => c.trackId !== id),
        }),
        selectedClipIds,
        selectedClipId: selectedClipIds[selectedClipIds.length - 1] ?? null,
      }
    })
  },

  // ------------------------------------------------------------- markers & work area

  addMarker: (time, name) => {
    get().pushHistory()
    set((s) => ({
      project: touch({
        ...s.project,
        markers: [
          ...(s.project.markers ?? []),
          { id: uid('mk'), time: Math.max(0, time), name },
        ].sort((a, b) => a.time - b.time),
      }),
    }))
  },

  removeMarker: (id) => {
    get().pushHistory()
    set((s) => ({
      project: touch({
        ...s.project,
        markers: (s.project.markers ?? []).filter((m) => m.id !== id),
      }),
    }))
  },

  setWorkArea: (inPoint, outPoint) => {
    get().pushHistory()
    set((s) => {
      // Normalise: both set and inverted → swap; equal → clear.
      let a = inPoint
      let b = outPoint
      if (a !== undefined && b !== undefined) {
        if (a > b) [a, b] = [b, a]
        if (Math.abs(a - b) < 1e-6) {
          a = undefined
          b = undefined
        }
      }
      return { project: touch({ ...s.project, inPoint: a, outPoint: b }) }
    })
  },

  addAssets: (assets) =>
    set((s) => ({
      project: touch({ ...s.project, assets: [...s.project.assets, ...assets] }),
    })),

  /**
   * Removes an asset **without** destroying its runtime.
   *
   * The old order was `dispose(id)` then `pushHistory()`, which made undo a lie:
   * the state came back but the object URL, the `<video>`, the AudioBuffer and the
   * decoder were already gone, so the restored clips rendered nothing. Runtimes are
   * now released by `releaseUnreachableRuntimes`, which only frees what no undo or
   * redo step can reach any more.
   */
  removeAsset: (id) => {
    get().pushHistory()
    set((s) => {
      const doomedClips = s.project.clips.filter((c) => c.assetId === id)
      // Keyed frames are cached per clip; those entries can never be hit again.
      doomedClips.forEach((c) => dropChromaCache(`${c.id}:`))
      return {
        project: touch({
          ...s.project,
          assets: s.project.assets.filter((a) => a.id !== id),
          // Clips pointing at a removed asset would render nothing forever.
          clips: s.project.clips.filter((c) => c.assetId !== id),
        }),
        selectedAssetIds: s.selectedAssetIds.filter((a) => a !== id),
        selectedClipId: doomedClips.some((c) => c.id === s.selectedClipId)
          ? null
          : s.selectedClipId,
      }
    })
    releaseUnreachableRuntimes(get())
  },

  updateAsset: (id, patch) =>
    set((s) => ({
      project: touch({
        ...s.project,
        assets: s.project.assets.map((a) => (a.id === id ? { ...a, ...patch } : a)),
      }),
    })),

  toggleAssetSelection: (id, additive) =>
    set((s) => {
      if (!additive) return { selectedAssetIds: s.selectedAssetIds.includes(id) ? [] : [id] }
      return {
        selectedAssetIds: s.selectedAssetIds.includes(id)
          ? s.selectedAssetIds.filter((a) => a !== id)
          : [...s.selectedAssetIds, id],
      }
    }),

  clearAssetSelection: () => set({ selectedAssetIds: [] }),

  setFrameEditorAsset: (assetId) =>
    set({ frameEditorAssetId: assetId, selectedFrameIds: [] }),

  selectFrames: (ids) => set({ selectedFrameIds: ids }),

  /**
   * Applies a frame-list edit to a sequence asset, then re-times the clips that use
   * it so the timeline agrees with the panel.
   *
   * Only clips that still *follow* the asset change length. A split or trimmed clip
   * keeps its pinned window and is merely clamped into what survived the edit —
   * that is the difference between "adding a photo lengthens my shot" and "editing
   * a hold makes two scenes overlap".
   */
  updateFrames: (assetId, updater) => {
    get().pushHistory()
    set((s) => {
      const asset = s.project.assets.find((a) => a.id === assetId)
      if (!asset?.frames) return s
      const frames = updater(asset.frames)
      const nextAsset = { ...asset, frames, frameCount: frames.length }
      const ticks = totalTicks(frames)
      return {
        project: touch({
          ...s.project,
          assets: s.project.assets.map((a) => (a.id === assetId ? nextAsset : a)),
          clips: s.project.clips.map((c) =>
            c.kind === 'sequence' && c.assetId === assetId
              ? retimeSequenceClip(c, c.fps ?? s.project.fps, ticks)
              : c,
          ),
        }),
        selectedFrameIds: s.selectedFrameIds.filter((id) => frames.some((f) => f.id === id)),
      }
    })
  },
}))

function touch(project: Project): Project {
  return { ...project, modifiedAt: Date.now() }
}

/** Every asset id reachable from the current project or any undo/redo step. */
export function reachableAssetIds(state: {
  project: Project
  past: Project[]
  future: Project[]
}): Set<string> {
  const ids = new Set<string>()
  for (const project of [state.project, ...state.past, ...state.future]) {
    for (const asset of project.assets) ids.add(asset.id)
  }
  return ids
}

/**
 * Frees decoded media for assets that no history step can bring back. Called after
 * any edit that drops an asset, and after the history is trimmed — never eagerly on
 * delete, because that is exactly what broke undo.
 */
export function releaseUnreachableRuntimes(state: {
  project: Project
  past: Project[]
  future: Project[]
}) {
  const alive = reachableAssetIds(state)
  for (const id of assetRegistry.trackedIds()) {
    if (alive.has(id)) continue
    // Procedural demo providers are bounded, shared across projects and re-used by
    // the green-screen sample; releasing them buys nothing and breaks that button.
    if (assetRegistry.hasProvider(id)) continue
    assetRegistry.dispose(id)
    disposeVideoDecoder(id)
  }
}

/** Asset duration in seconds for video/audio clips, or 0 when there is no asset. */
function assetSeconds(project: Project, assetId: string | undefined): number {
  return findAsset(project, assetId)?.duration ?? 0
}

/**
 * Project length in seconds — the end of the last clip. An empty project has
 * duration zero (never a phantom five seconds that exports black frames).
 */
export function projectDuration(project: Project): number {
  return project.clips.reduce((max, c) => Math.max(max, c.start + c.duration), 0)
}

/** True when at least one clip would draw pixels — the gate for exporting video. */
export function hasRenderableContent(project: Project): boolean {
  return project.clips.some(
    (c) =>
      (c.kind === 'sequence' || c.kind === 'image' || c.kind === 'video' || c.kind === 'text') &&
      c.duration > 0.01,
  )
}

export function clipsAt(project: Project, trackId: string, time: number): Clip[] {
  return project.clips.filter(
    (c) => c.trackId === trackId && time >= c.start && time < c.start + c.duration,
  )
}

/**
 * Local-time → source tick for a sequence clip (holds + offset + span + speed).
 * Pass `assetTicks` so a pinned clip stops at the end of its own window instead of
 * running into the next scene's photographs.
 */
export function clipSourceTick(clip: Clip, localTime: number, assetTicks?: number): number {
  return sequenceTickAt(clip, localTime, assetTicks)
}

/** Local-time → source second for a video/audio clip (offset + span + speed). */
export function clipSourceSeconds(
  clip: Clip,
  localTime: number,
  assetDuration?: number,
): number {
  return avSourceTime(clip, localTime, assetDuration)
}

/** The clamped source window of a video/audio clip, for the inspector and export. */
export function clipAvRange(project: Project, clip: Clip) {
  return avRange(clip, assetSeconds(project, clip.assetId))
}

/**
 * How much source a clip can reach, for trim clamping. Synthesised sounds and
 * effects have no measurable medium and come back unbounded on purpose.
 */
export function sourceLimitsFor(project: Project, clip: Clip): SourceLimits {
  if (clip.kind === 'sequence' && clip.assetId) {
    return { ticks: assetTicks(findAsset(project, clip.assetId)) }
  }
  if ((clip.kind === 'video' || clip.kind === 'audio') && clip.assetId) {
    return { seconds: assetSeconds(project, clip.assetId) }
  }
  return {}
}

/** Re-derives an asset-backed clip after its asset changed length. */
export function retimeClipForAsset(project: Project, clip: Clip): Clip {
  if (clip.kind === 'sequence' && clip.assetId) {
    return retimeSequenceClip(clip, clip.fps ?? project.fps, assetTicks(findAsset(project, clip.assetId)))
  }
  if ((clip.kind === 'video' || clip.kind === 'audio') && clip.assetId) {
    return retimeAvClip(clip, assetSeconds(project, clip.assetId))
  }
  return clip
}
