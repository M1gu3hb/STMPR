import { useEffect, useState } from 'react'
import {
  Check,
  CloudAlert,
  Dot,
  Download,
  FilePlus2,
  FolderOpen,
  Loader2,
  Redo2,
  Save,
  Undo2,
} from 'lucide-react'
import { useStore } from '../state/store.ts'
import {
  flushSave,
  useSaveStatus,
  type SaveStatus,
} from '../persistence/projectRepository.ts'
import { retryFailedWrites, useMediaQueueStatus } from '../persistence/mediaQueue.ts'
import { storageUsage, type StorageUsage } from '../persistence/database.ts'

function Action({
  icon,
  label,
  onClick,
  disabled,
  title,
}: {
  icon: React.ReactNode
  label: string
  onClick: () => void
  disabled?: boolean
  title?: string
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title ?? label}
      className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-ink-dim transition hover:bg-white/5 hover:text-ink disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent"
    >
      {icon}
      <span className="hidden lg:inline">{label}</span>
    </button>
  )
}

/**
 * Truthful save state. "Guardado" appears only when the project row **and** every
 * blob it references are committed; anything short of that gets its own label, so
 * the indicator can never claim durability the storage layer has not delivered.
 */
function SaveIndicator() {
  const status = useSaveStatus()
  const media = useMediaQueueStatus()
  const [retrying, setRetrying] = useState(false)

  if (status === 'idle') return null

  const map: Record<Exclude<SaveStatus, 'idle'>, { icon: React.ReactNode; text: string; cls: string; hint: string }> = {
    unsaved: {
      icon: <Dot size={11} />,
      text: 'Cambios sin guardar',
      cls: 'text-ink-faint',
      hint: 'Hay ediciones que todavía no se han escrito en disco.',
    },
    saving: {
      icon: <Loader2 size={11} className="animate-spin" />,
      text: 'Guardando…',
      cls: 'text-ink-faint',
      hint: 'Escribiendo el proyecto en IndexedDB.',
    },
    'pending-media': {
      icon: <Loader2 size={11} className="animate-spin" />,
      text: `Medios pendientes${media.pending > 0 ? ` (${media.pending})` : ''}`,
      cls: 'text-amber-300',
      hint: 'Las fotos, vídeos o audios todavía se están escribiendo en disco. El proyecto aún no está a salvo.',
    },
    saved: {
      icon: <Check size={11} />,
      text: 'Guardado',
      cls: 'text-emerald-400/90',
      hint: 'Proyecto y todos sus medios confirmados en IndexedDB.',
    },
    'media-error': {
      icon: <CloudAlert size={11} />,
      text: media.quotaExceeded ? 'Sin espacio: medios sin guardar' : 'Error al guardar medios',
      cls: 'text-red-400',
      hint: 'Los medios siguen en memoria y se pueden reintentar, pero no sobrevivirán a una recarga.',
    },
    error: {
      icon: <CloudAlert size={11} />,
      text: 'Error al guardar',
      cls: 'text-red-400',
      hint: 'El navegador rechazó la escritura del proyecto.',
    },
  }
  const m = map[status]

  return (
    <span className={`flex items-center gap-1 text-[10.5px] ${m.cls}`} title={m.hint}>
      {m.icon} {m.text}
      {status === 'media-error' && (
        <button
          type="button"
          disabled={retrying}
          onClick={() => {
            setRetrying(true)
            void retryFailedWrites()
              .then(() => flushSave(useStore.getState().project))
              .finally(() => setRetrying(false))
          }}
          className="ml-1 rounded border border-red-400/40 px-1.5 py-px text-[10px] font-medium text-red-200 transition hover:bg-red-400/15 disabled:opacity-50"
        >
          {retrying ? 'Reintentando…' : 'Reintentar'}
        </button>
      )}
    </span>
  )
}

function StorageBadge() {
  const [usage, setUsage] = useState<StorageUsage | null>(null)

  useEffect(() => {
    let cancelled = false
    const refresh = () => {
      void storageUsage().then((u) => {
        if (!cancelled) setUsage(u)
      })
    }
    refresh()
    const id = setInterval(refresh, 30_000)
    return () => {
      cancelled = true
      clearInterval(id)
    }
  }, [])

  if (!usage || usage.ratio === null) return null
  const pct = Math.round(usage.ratio * 100)
  const mb = Math.round(usage.usedBytes / (1024 * 1024))
  const warn = usage.ratio > 0.75
  return (
    <span
      className={`hidden font-mono text-[10px] xl:inline ${warn ? 'text-amber-300' : 'text-ink-faint'}`}
      title={`Almacenamiento local usado: ${mb} MB (${pct}% de la cuota del navegador)`}
    >
      {warn ? '⚠ ' : ''}
      {mb} MB
    </span>
  )
}

export function TopBar({
  onExport,
  onOpenProjects,
}: {
  onExport: () => void
  onOpenProjects: () => void
}) {
  const project = useStore((s) => s.project)
  const undo = useStore((s) => s.undo)
  const redo = useStore((s) => s.redo)
  const newProject = useStore((s) => s.newProject)
  const canUndo = useStore((s) => s.past.length > 0)
  const canRedo = useStore((s) => s.future.length > 0)
  const showToast = useStore((s) => s.showToast)

  return (
    <header className="flex h-12 shrink-0 items-center gap-3 border-b border-line bg-panel px-3">
      <div className="flex items-center gap-2">
        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-br from-accent to-accent-2 text-sm shadow-[0_2px_10px_-2px_rgba(139,92,246,0.9)]">
          🎬
        </span>
        <div className="leading-none">
          <h1 className="text-[13px] font-semibold tracking-tight text-ink">StopMotion Studio</h1>
          <p className="mt-0.5 hidden text-[10px] text-ink-faint xl:block">
            Crea escenas. Añade efectos. Da vida a tus figuras.
          </p>
        </div>
      </div>

      <div className="mx-1 h-5 w-px bg-line" />

      <nav className="flex items-center gap-0.5">
        <Action
          icon={<FilePlus2 size={14} />}
          label="Nuevo proyecto"
          onClick={() => {
            newProject()
            showToast('Proyecto nuevo creado')
          }}
        />
        <Action icon={<FolderOpen size={14} />} label="Proyectos" onClick={onOpenProjects} />
        <Action
          icon={<Save size={14} />}
          label="Guardar"
          title="Guardar ahora (también se guarda solo)"
          onClick={() => {
            void flushSave(useStore.getState().project).then((ok) => {
              showToast(ok ? 'Proyecto guardado en este navegador' : 'No se pudo guardar el proyecto')
            })
          }}
        />
        <Action
          icon={<Undo2 size={14} />}
          label="Deshacer"
          title="Deshacer (Ctrl+Z)"
          onClick={undo}
          disabled={!canUndo}
        />
        <Action
          icon={<Redo2 size={14} />}
          label="Rehacer"
          title="Rehacer (Ctrl+Shift+Z)"
          onClick={redo}
          disabled={!canRedo}
        />
      </nav>

      <div className="ml-auto flex items-center gap-3">
        <SaveIndicator />
        <StorageBadge />
        <div className="hidden items-center gap-2 rounded-lg border border-line-soft bg-panel-2 px-2.5 py-1.5 sm:flex">
          <span className="text-[10px] uppercase tracking-wide text-ink-faint">Proyecto</span>
          <span className="max-w-[190px] truncate text-xs font-medium text-ink">{project.name}</span>
        </div>

        <button
          type="button"
          onClick={onExport}
          className="flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-accent to-accent-2 px-3.5 py-2 text-xs font-semibold text-white shadow-[0_3px_16px_-4px_rgba(99,102,241,0.9)] transition hover:brightness-110"
        >
          <Download size={14} /> Exportar
        </button>
      </div>
    </header>
  )
}
