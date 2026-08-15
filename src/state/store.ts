import { create } from 'zustand'
import type { Clip, MediaAsset, Project, SidebarSection, Track } from './types'
import { assetRegistry } from '../media/assetRegistry'
import { sequenceDuration } from '../core/time'

const HISTORY_LIMIT = 60

export const DEFAULT_TRACKS: Track[] = [
  { id: 'v3', name: 'VIDEO 3 — Efectos', kind: 'video', muted: false, hidden: false, locked: false },
  { id: 'v2', name: 'VIDEO 2 — Overlays', kind: 'video', muted: false, hidden: false, locked: false },
  { id: 'v1', name: 'VIDEO 1 — Stop Motion', kind: 'video', muted: false, hidden: false, locked: false },
  { id: 'a2', name: 'AUDIO 2 — Efectos', kind: 'audio', muted: false, hidden: false, locked: false },
  { id: 'a1', name: 'AUDIO 1 — Música', kind: 'audio', muted: false, hidden: false, locked: false },
]

/**
 * Video tracks render bottom-up: VIDEO 1 is the base layer, VIDEO 3 composites last.
 * The UI lists them top-down, so rendering walks this array in reverse.
 */
export const VIDEO_TRACK_ORDER = ['v1', 'v2', 'v3']

export function emptyProject(name = 'Proyecto sin título'): Project {
  return {
    name,
    width: 1280,
    height: 720,
    fps: 12,
    tracks: DEFAULT_TRACKS.map((t) => ({ ...t })),
    clips: [],
  }
}

interface StoreState {
  project: Project
  assets: MediaAsset[]
  section: SidebarSection
  selectedClipId: string | null
  selectedAssetIds: string[]
  /** Horizontal timeline zoom, in pixels per second. */
  pixelsPerSecond: number
  past: Project[]
  future: Project[]
  toast: string | null

  // history
  pushHistory: () => void
  undo: () => void
  redo: () => void

  // project
  setSection: (section: SidebarSection) => void
  setProjectFps: (fps: number) => void
  renameProject: (name: string) => void
  newProject: () => void
  setPixelsPerSecond: (pps: number) => void
  showToast: (message: string | null) => void

  // clips
  addClip: (clip: Clip) => void
  addClips: (clips: Clip[]) => void
  updateClip: (id: string, patch: Partial<Clip>) => void
  removeClip: (id: string) => void
  splitClipAt: (time: number) => void
  selectClip: (id: string | null) => void

  // assets
  addAssets: (assets: MediaAsset[]) => void
  removeAsset: (id: string) => void
  toggleAssetSelection: (id: string, additive: boolean) => void
  clearAssetSelection: () => void
}

export const useStore = create<StoreState>((set, get) => ({
  project: emptyProject(),
  assets: [],
  section: 'media',
  selectedClipId: null,
  selectedAssetIds: [],
  pixelsPerSecond: 90,
  past: [],
  future: [],
  toast: null,

  pushHistory: () =>
    set((s) => ({
      past: [...s.past, s.project].slice(-HISTORY_LIMIT),
      future: [],
    })),

  undo: () =>
    set((s) => {
      if (s.past.length === 0) return s
      const previous = s.past[s.past.length - 1]
      return {
        past: s.past.slice(0, -1),
        project: previous,
        future: [s.project, ...s.future].slice(0, HISTORY_LIMIT),
        selectedClipId: previous.clips.some((c) => c.id === s.selectedClipId)
          ? s.selectedClipId
          : null,
      }
    }),

  redo: () =>
    set((s) => {
      if (s.future.length === 0) return s
      const next = s.future[0]
      return {
        past: [...s.past, s.project].slice(-HISTORY_LIMIT),
        project: next,
        future: s.future.slice(1),
        selectedClipId: next.clips.some((c) => c.id === s.selectedClipId) ? s.selectedClipId : null,
      }
    }),

  setSection: (section) => set({ section }),

  setProjectFps: (fps) => {
    get().pushHistory()
    set((s) => ({
      project: {
        ...s.project,
        fps,
        // Retiming stop-motion sequences is the whole point of the FPS control:
        // the same frames now occupy a different span of time.
        clips: s.project.clips.map((c) =>
          c.kind === 'sequence' && c.assetId
            ? retimeSequence(c, fps, assetRegistry.getFrames(c.assetId)?.length ?? 0)
            : c,
        ),
      },
    }))
  },

  renameProject: (name) => set((s) => ({ project: { ...s.project, name } })),

  newProject: () => {
    get().pushHistory()
    set((s) => ({
      project: { ...emptyProject('Proyecto sin título'), fps: s.project.fps },
      selectedClipId: null,
    }))
  },

  setPixelsPerSecond: (pps) => set({ pixelsPerSecond: Math.max(14, Math.min(420, pps)) }),

  showToast: (message) => set({ toast: message }),

  addClip: (clip) => {
    get().pushHistory()
    set((s) => ({ project: { ...s.project, clips: [...s.project.clips, clip] } }))
  },

  addClips: (clips) => {
    if (clips.length === 0) return
    get().pushHistory()
    set((s) => ({ project: { ...s.project, clips: [...s.project.clips, ...clips] } }))
  },

  updateClip: (id, patch) =>
    set((s) => ({
      project: {
        ...s.project,
        clips: s.project.clips.map((c) => (c.id === id ? { ...c, ...patch } : c)),
      },
    })),

  removeClip: (id) => {
    get().pushHistory()
    set((s) => ({
      project: { ...s.project, clips: s.project.clips.filter((c) => c.id !== id) },
      selectedClipId: s.selectedClipId === id ? null : s.selectedClipId,
    }))
  },

  splitClipAt: (time) => {
    const { selectedClipId, project } = get()
    const clip = project.clips.find((c) => c.id === selectedClipId)
    if (!clip) return
    // Refuse degenerate splits — a sub-frame sliver is never what the user meant.
    if (time <= clip.start + 0.05 || time >= clip.start + clip.duration - 0.05) return

    get().pushHistory()
    const leftDuration = time - clip.start
    const left: Clip = { ...clip, duration: leftDuration }
    const right: Clip = {
      ...clip,
      id: uid('clip'),
      start: time,
      duration: clip.duration - leftDuration,
      name: `${clip.name} (2)`,
    }
    set((s) => ({
      project: {
        ...s.project,
        clips: s.project.clips.flatMap((c) => (c.id === clip.id ? [left, right] : [c])),
      },
      selectedClipId: left.id,
    }))
  },

  selectClip: (id) => set({ selectedClipId: id }),

  addAssets: (assets) => set((s) => ({ assets: [...s.assets, ...assets] })),

  removeAsset: (id) => {
    assetRegistry.dispose(id)
    set((s) => ({
      assets: s.assets.filter((a) => a.id !== id),
      selectedAssetIds: s.selectedAssetIds.filter((a) => a !== id),
    }))
  },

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
}))

function retimeSequence(clip: Clip, fps: number, frameCount: number): Clip {
  if (frameCount <= 0) return clip
  return { ...clip, fps, duration: sequenceDuration(frameCount, fps, clip.speed ?? 1) }
}

let counter = 0
export function uid(prefix = 'id'): string {
  counter += 1
  return `${prefix}_${counter.toString(36)}_${Math.random().toString(36).slice(2, 7)}`
}

/** Project length in seconds — the end of the last clip, with a sane floor. */
export function projectDuration(project: Project): number {
  const end = project.clips.reduce((max, c) => Math.max(max, c.start + c.duration), 0)
  return Math.max(end, 5)
}

export function clipsAt(project: Project, trackId: string, time: number): Clip[] {
  return project.clips.filter(
    (c) => c.trackId === trackId && time >= c.start && time < c.start + c.duration,
  )
}
