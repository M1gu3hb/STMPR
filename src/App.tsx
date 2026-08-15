import { useEffect, useRef, useState } from 'react'
import { useStore } from './state/store'
import { TopBar } from './editor/TopBar'
import { Sidebar } from './editor/Sidebar'
import { Preview } from './player/Preview'
import { Timeline } from './timeline/Timeline'
import { Inspector } from './panels/Inspector'
import { Onboarding } from './editor/Onboarding'
import { ExportModal } from './export/ExportModal'
import { buildDemoProject, registerDemoAssets } from './demo/demoProject'
import { hasSeenOnboarding, loadProject } from './state/persistence'

/** Transient status message, bottom-centre. */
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
    // Anchored below the top bar: at the bottom it would sit on top of the timeline.
    <div className="pointer-events-none fixed left-1/2 top-16 z-40 -translate-x-1/2">
      <div className="animate-fade-in rounded-lg border border-line bg-panel-3/95 px-4 py-2.5 text-xs text-ink shadow-[0_10px_40px_-10px_rgba(0,0,0,0.9)] backdrop-blur">
        {toast}
      </div>
    </div>
  )
}

export function App() {
  // Read on first render rather than in an effect, so the tour never flashes in
  // after the editor has already painted.
  const [showOnboarding, setShowOnboarding] = useState(() => !hasSeenOnboarding())
  const [showExport, setShowExport] = useState(false)
  const bootstrapped = useRef(false)

  // Bootstrap: register the built-in footage, then restore a save or load the demo.
  useEffect(() => {
    if (bootstrapped.current) return
    bootstrapped.current = true

    const store = useStore.getState()
    const assets = registerDemoAssets(12)
    store.addAssets(assets)

    const saved = loadProject()
    useStore.setState({ project: saved ?? buildDemoProject(12) })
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
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (!store.selectedClipId) return
        e.preventDefault()
        store.removeClip(store.selectedClipId)
      } else if (e.key === 'Escape') {
        store.selectClip(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <div className="flex h-full min-w-[720px] flex-col overflow-hidden bg-base">
      <TopBar onExport={() => setShowExport(true)} />

      <div className="flex min-h-0 flex-1">
        <Sidebar />

        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          <Preview />
          <div className="h-[300px] shrink-0">
            <Timeline />
          </div>
        </main>

        {/* Hidden on narrow screens so the editor degrades instead of breaking. */}
        <div className="hidden lg:flex">
          <Inspector />
        </div>
      </div>

      {showOnboarding && <Onboarding onClose={() => setShowOnboarding(false)} />}
      {showExport && <ExportModal onClose={() => setShowExport(false)} />}
      <Toast />
    </div>
  )
}
