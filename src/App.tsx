import { useEffect, useRef, useState } from 'react'
import { useStore } from './state/store.ts'
import { transport } from './state/transport.ts'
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
      } else if (mod && e.key.toLowerCase() === 'd') {
        // Duplicate the selected clip in place (shifted right by its duration).
        const clip = store.project.clips.find((c) => c.id === store.selectedClipId)
        if (clip) {
          e.preventDefault()
          const copy = { ...clip, id: `${clip.id}_d${Date.now().toString(36)}`, start: clip.start + clip.duration }
          store.addClip(copy)
          store.selectClip(copy.id)
        }
      } else if (e.key === 's' || e.key === 'S') {
        if (store.selectedClipId) {
          e.preventDefault()
          store.splitClipAt(transport.getTime())
        }
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (store.selectedFrameIds.length > 0) return // the strip handles frames
        if (!store.selectedClipId) return
        e.preventDefault()
        store.removeClip(store.selectedClipId)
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
            <div className="h-[264px] shrink-0">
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
