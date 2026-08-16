import { useEffect, useRef, useState } from 'react'
import { projectDuration, useStore } from './state/store.ts'
import { transport } from './state/transport.ts'
import {
  copySelectedClips,
  cutSelectedClips,
  duplicateSelectedClips,
  pasteClips,
} from './state/actions.ts'
import { seekTo } from './player/useEngine.ts'
import { TopBar } from './editor/TopBar'
import { Sidebar } from './editor/Sidebar'
import { Preview } from './player/Preview'
import { Timeline } from './timeline/Timeline'
import { Inspector } from './panels/Inspector'
import { FrameStrip } from './panels/FrameStrip'
import { Onboarding } from './editor/Onboarding'
import { ExportModal } from './export/ExportModal'
import { ProjectsModal } from './editor/ProjectsModal'
import { CaptureStudio } from './capture/CaptureStudio'
import { ErrorBoundary } from './editor/ErrorBoundary'
import { buildDemoProject } from './demo/demoProject.ts'
import {
  describeMissingMedia,
  flushSave,
  installResolvers,
  migrateLegacyLocalStorage,
  parseProjectRow,
  referencedBlobIds,
  restoreProjectRuntime,
  scheduleAutosave,
  setLiveBlobProvider,
} from './persistence/projectRepository.ts'
import { db } from './persistence/database.ts'
import {
  hasSeenOnboarding,
  lastOpenProjectId,
  rememberOpenProject,
} from './persistence/settings.ts'

/** Transient status message, top-centre (bottom would cover the timeline). */
function Toast() {
  const toast = useStore((s) => s.toast)
  const showToast = useStore((s) => s.showToast)

  useEffect(() => {
    if (!toast) return
    const id = setTimeout(() => showToast(null), 4200)
    return () => clearTimeout(id)
  }, [toast, showToast])

  if (!toast) return null

  return (
    <div className="pointer-events-none fixed left-1/2 top-16 z-40 -translate-x-1/2">
      <div className="animate-fade-in rounded-lg border border-line bg-panel-3/95 px-4 py-2.5 text-xs text-ink shadow-[0_10px_40px_-10px_rgba(0,0,0,0.9)] backdrop-blur">
        {toast}
      </div>
    </div>
  )
}

/**
 * Bootstraps the editor: wires persistence, restores the last open project (or the
 * legacy localStorage save, or the demo) and starts autosave.
 */
async function bootstrap(): Promise<void> {
  installResolvers()

  // Teach the blob collector about everything still reachable from memory: the open
  // project and every state undo/redo could restore. Without this, deleting a
  // project (or an asset) collects blobs the session is still using.
  setLiveBlobProvider(() => {
    const state = useStore.getState()
    const ids = new Set<string>()
    for (const project of [state.project, ...state.past, ...state.future]) {
      referencedBlobIds(project).forEach((id) => ids.add(id))
    }
    return ids
  })

  const legacy = await migrateLegacyLocalStorage().catch(() => null)

  let restored = legacy
  if (!restored) {
    const lastId = lastOpenProjectId()
    if (lastId) {
      try {
        const row = await db.projects.get(lastId)
        restored = row ? parseProjectRow(row.json) : null
      } catch {
        restored = null
      }
    }
  }

  if (restored) {
    const report = await restoreProjectRuntime(restored)
    // A project with missing media still opens — losing the edit on top of losing
    // the photo would be worse — but it is never presented as intact.
    useStore.getState().loadProject(restored)
    useStore.getState().setMissingMedia(report.missing)
    rememberOpenProject(restored.id)
    if (!report.ok) {
      const detail = report.missing.slice(0, 3).map(describeMissingMedia).join(' · ')
      useStore
        .getState()
        .showToast(
          `Proyecto incompleto: faltan ${report.missing.length} medio(s). ${detail}${
            report.missing.length > 3 ? ' …' : ''
          }`,
        )
    }
    return
  }

  const demo = buildDemoProject(12)
  await restoreProjectRuntime(demo)
  useStore.getState().loadProject(demo)
  rememberOpenProject(demo.id)
}

export function App() {
  // Read on first render rather than in an effect, so the tour never flashes in
  // after the editor has already painted.
  const [showOnboarding, setShowOnboarding] = useState(() => !hasSeenOnboarding())
  const [timelineHeight, setTimelineHeight] = useState(() => {
    try {
      const saved = Number(localStorage.getItem('stmpr.timelineHeight'))
      return Number.isFinite(saved) && saved >= 160 ? saved : 264
    } catch {
      return 264
    }
  })
  const timelineHeightRef = useRef(timelineHeight)
  useEffect(() => {
    timelineHeightRef.current = timelineHeight
  }, [timelineHeight])
  const [showExport, setShowExport] = useState(false)
  const [showProjects, setShowProjects] = useState(false)
  const [ready, setReady] = useState(false)
  const captureOpen = useStore((s) => s.captureOpen)
  const setCaptureOpen = useStore((s) => s.setCaptureOpen)
  const bootstrapped = useRef(false)

  useEffect(() => {
    if (bootstrapped.current) return
    bootstrapped.current = true
    void bootstrap()
      .catch(() => {
        // IndexedDB unavailable (private mode): still run, just without persistence.
        useStore.getState().loadProject(buildDemoProject(12))
        useStore
          .getState()
          .showToast('Este navegador no permite guardar localmente; los cambios no persistirán.')
      })
      .finally(() => setReady(true))
  }, [])

  // Autosave: any project mutation schedules a debounced write to IndexedDB.
  useEffect(() => {
    let lastProject = useStore.getState().project
    const unsub = useStore.subscribe((state) => {
      if (state.project !== lastProject) {
        // Whichever project is open becomes the one we reopen. "Nuevo proyecto"
        // used to skip this, so a reload silently reopened the *previous* project
        // and the new work looked lost (it was in IndexedDB, just never opened).
        if (state.project.id !== lastProject.id) rememberOpenProject(state.project.id)
        lastProject = state.project
        scheduleAutosave(() => useStore.getState().project)
      }
    })
    const onBeforeUnload = () => {
      void flushSave(useStore.getState().project)
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => {
      unsub()
      window.removeEventListener('beforeunload', onBeforeUnload)
    }
  }, [])

  // Global editing shortcuts.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return
      if (target?.isContentEditable) return

      const store = useStore.getState()
      const mod = e.ctrlKey || e.metaKey

      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        if (e.shiftKey) store.redo()
        else store.undo()
      } else if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault()
        store.redo()
      } else if (mod && e.key.toLowerCase() === 'c') {
        if (store.selectedClipIds.length > 0) {
          e.preventDefault()
          const n = copySelectedClips()
          if (n > 0) store.showToast(`${n} clip(s) copiados`)
        }
      } else if (mod && e.key.toLowerCase() === 'x') {
        if (store.selectedClipIds.length > 0) {
          e.preventDefault()
          const n = cutSelectedClips()
          if (n > 0) store.showToast(`${n} clip(s) cortados`)
        }
      } else if (mod && e.key.toLowerCase() === 'v') {
        e.preventDefault()
        const n = pasteClips(transport.getTime())
        if (n > 0) store.showToast(`${n} clip(s) pegados en el playhead`)
      } else if (mod && e.key.toLowerCase() === 'd') {
        if (store.selectedClipIds.length > 0) {
          e.preventDefault()
          duplicateSelectedClips()
        }
      } else if (e.key === 's' || e.key === 'S') {
        if (store.selectedClipId) {
          e.preventDefault()
          store.splitClipAt(transport.getTime())
        }
      } else if (e.key === 'i' || e.key === 'I') {
        e.preventDefault()
        if (e.shiftKey) store.setWorkArea(undefined, store.project.outPoint)
        else store.setWorkArea(transport.getTime(), store.project.outPoint)
      } else if (e.key === 'o' || e.key === 'O') {
        e.preventDefault()
        if (e.shiftKey) store.setWorkArea(store.project.inPoint, undefined)
        else store.setWorkArea(store.project.inPoint, transport.getTime())
      } else if (e.key === 'm' || e.key === 'M') {
        e.preventDefault()
        if (e.shiftKey) {
          // Remove the marker nearest to the playhead (within half a second).
          const t = transport.getTime()
          const nearest = [...(store.project.markers ?? [])].sort(
            (a, b) => Math.abs(a.time - t) - Math.abs(b.time - t),
          )[0]
          if (nearest && Math.abs(nearest.time - t) < 0.5) store.removeMarker(nearest.id)
        } else {
          store.addMarker(transport.getTime())
        }
      } else if (e.key === 'l' || e.key === 'L') {
        e.preventDefault()
        store.setLoopPlayback(!store.loopPlayback)
        store.showToast(store.loopPlayback ? 'Loop desactivado' : 'Loop activado')
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault()
        window.dispatchEvent(new CustomEvent('stmpr:fit-timeline'))
      } else if (e.key === 'End') {
        e.preventDefault()
        seekTo(projectDuration(store.project))
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (store.selectedFrameIds.length > 0) return // the strip handles frames
        if (store.selectedClipIds.length === 0) return
        e.preventDefault()
        store.removeClips(store.selectedClipIds, { ripple: e.shiftKey })
      } else if (e.key === 'Escape') {
        store.selectClip(null)
        store.selectFrames([])
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <ErrorBoundary>
      <div className="flex h-full min-w-[720px] flex-col overflow-hidden bg-base">
        <TopBar onExport={() => setShowExport(true)} onOpenProjects={() => setShowProjects(true)} />

        <div className="flex min-h-0 flex-1">
          <Sidebar />

          <main className="flex min-h-0 min-w-0 flex-1 flex-col">
            <Preview />
            <FrameStrip />
            {/* Drag handle: the timeline panel is resizable, not a fixed 264 px. */}
            <div
              onPointerDown={(e) => {
                e.preventDefault()
                const startY = e.clientY
                const startHeight = timelineHeightRef.current
                const onMove = (ev: PointerEvent) => {
                  const next = Math.min(
                    Math.max(160, startHeight + (startY - ev.clientY)),
                    Math.max(200, window.innerHeight - 220),
                  )
                  setTimelineHeight(next)
                }
                const onUp = () => {
                  window.removeEventListener('pointermove', onMove)
                  window.removeEventListener('pointerup', onUp)
                  try {
                    localStorage.setItem('stmpr.timelineHeight', String(timelineHeightRef.current))
                  } catch {
                    /* preference simply does not stick */
                  }
                }
                window.addEventListener('pointermove', onMove)
                window.addEventListener('pointerup', onUp)
              }}
              title="Arrastra para cambiar la altura de la linea de tiempo"
              className="h-1.5 shrink-0 cursor-row-resize bg-line/60 transition hover:bg-accent/60"
            />
            <div style={{ height: timelineHeight }} className="shrink-0">
              <Timeline />
            </div>
          </main>

          {/* Hidden on narrow screens so the editor degrades instead of breaking. */}
          <div className="hidden lg:flex">
            <Inspector />
          </div>
        </div>

        {ready && showOnboarding && <Onboarding onClose={() => setShowOnboarding(false)} />}
        {showExport && <ExportModal onClose={() => setShowExport(false)} />}
        {showProjects && <ProjectsModal onClose={() => setShowProjects(false)} />}
        {captureOpen && <CaptureStudio onClose={() => setCaptureOpen(false)} />}
        <Toast />
      </div>
    </ErrorBoundary>
  )
}
