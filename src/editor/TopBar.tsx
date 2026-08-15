import { Download, FilePlus2, Redo2, Save, Undo2 } from 'lucide-react'
import { useStore } from '../state/store'
import { saveProject } from '../state/persistence'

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

export function TopBar({ onExport }: { onExport: () => void }) {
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
        <Action
          icon={<Save size={14} />}
          label="Guardar"
          title="Guardar en este navegador"
          onClick={() => {
            const ok = saveProject(project)
            showToast(ok ? 'Proyecto guardado en este navegador' : 'No se pudo guardar el proyecto')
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
