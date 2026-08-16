import { useEffect, useRef, useState } from 'react'
import {
  Copy,
  FileDown,
  FileUp,
  FolderOpen,
  Loader2,
  Pencil,
  Shield,
  Trash2,
  X,
} from 'lucide-react'
import { useStore } from '../state/store.ts'
import {
  deleteProjectFromDb,
  flushSave,
  listProjects,
  parseProjectRow,
  restoreProjectRuntime,
  saveProjectToDb,
  type ProjectSummary,
} from '../persistence/projectRepository.ts'
import { db, requestPersistentStorage } from '../persistence/database.ts'
import { rememberOpenProject } from '../persistence/settings.ts'
// zip.js loads on demand — .stmpr is not part of the editor's critical path.
import type { StmprProgress } from '../export/stmpr.ts'
import { downloadBlob, safeFilename } from '../export/exporter.ts'
import { uid } from '../state/store.ts'

export function ProjectsModal({ onClose }: { onClose: () => void }) {
  const project = useStore((s) => s.project)
  const loadProject = useStore((s) => s.loadProject)
  const showToast = useStore((s) => s.showToast)

  const [projects, setProjects] = useState<ProjectSummary[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [stmprProgress, setStmprProgress] = useState<StmprProgress | null>(null)
  const importInput = useRef<HTMLInputElement>(null)

  const refresh = () => {
    void listProjects()
      .then(setProjects)
      .catch(() => setProjects([]))
  }

  useEffect(refresh, [])

  const open = async (id: string) => {
    if (id === project.id) {
      onClose()
      return
    }
    setBusy(id)
    try {
      // Persist the current project before switching so nothing is lost.
      await flushSave(useStore.getState().project)
      const row = await db.projects.get(id)
      const parsed = row ? parseProjectRow(row.json) : null
      if (!parsed) {
        showToast('Este proyecto está corrupto o es de una versión más nueva.')
        return
      }
      const report = await restoreProjectRuntime(parsed)
      loadProject(parsed)
      rememberOpenProject(parsed.id)
      if (!report.ok) {
        showToast(
          `Proyecto abierto, pero falta media de: ${report.missingAssets.slice(0, 3).join(', ')}.`,
        )
      }
      onClose()
    } finally {
      setBusy(null)
    }
  }

  const duplicate = async (id: string) => {
    setBusy(id)
    try {
      const row = await db.projects.get(id)
      const parsed = row ? parseProjectRow(row.json) : null
      if (!parsed) return
      const copy = { ...parsed, id: uid('proj'), name: `${parsed.name} (copia)`, createdAt: Date.now() }
      // Blobs are shared by reference — duplicating a project costs kilobytes.
      await saveProjectToDb(copy, row?.cover)
      refresh()
      showToast('Proyecto duplicado.')
    } finally {
      setBusy(null)
    }
  }

  const rename = async (summary: ProjectSummary) => {
    const name = window.prompt('Nuevo nombre del proyecto:', summary.name)
    if (!name?.trim()) return
    const row = await db.projects.get(summary.id)
    const parsed = row ? parseProjectRow(row.json) : null
    if (!parsed) return
    parsed.name = name.trim()
    await saveProjectToDb(parsed, row?.cover)
    if (summary.id === project.id) {
      useStore.getState().renameProject(name.trim())
    }
    refresh()
  }

  /**
   * Deleting the project you are looking at used to wipe its media: the row went
   * away, the blob collector only consulted stored projects, and every photo of the
   * still-open project became "unreferenced". Deletion now refuses to touch the open
   * project until you switch away from it.
   */
  const remove = async (summary: ProjectSummary) => {
    if (summary.id === project.id) {
      showToast(
        'No se puede eliminar el proyecto abierto. Abre otro proyecto (o crea uno nuevo) y vuelve a intentarlo.',
      )
      return
    }
    if (
      !window.confirm(
        `¿Eliminar "${summary.name}" definitivamente? Sus fotos y audio importados se limpiarán si ningún otro proyecto ni el proyecto abierto los usa.`,
      )
    ) {
      return
    }
    setBusy(summary.id)
    try {
      // Make sure the open project is on disk first: the collector uses stored
      // projects plus the live provider, and a half-saved project could otherwise
      // lose blobs it has not yet written a row for.
      await flushSave(useStore.getState().project)
      await deleteProjectFromDb(summary.id)
      refresh()
      showToast('Proyecto eliminado.')
    } finally {
      setBusy(null)
    }
  }

  const exportCurrent = async () => {
    setBusy('export')
    try {
      const { exportStmpr } = await import('../export/stmpr.ts')
      const handle = exportStmpr(useStore.getState().project, setStmprProgress)
      const blob = await handle.promise
      downloadBlob(blob, `${safeFilename(project.name)}.stmpr`)
      showToast('Proyecto exportado como .stmpr')
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'No se pudo exportar el proyecto.')
    } finally {
      setBusy(null)
      setStmprProgress(null)
    }
  }

  const importFile = async (file: File | undefined) => {
    if (!file) return
    setBusy('import')
    try {
      const { importStmpr } = await import('../export/stmpr.ts')
      const handle = importStmpr(file, setStmprProgress)
      const imported = await handle.promise
      await flushSave(useStore.getState().project)
      await saveProjectToDb(imported)
      const report = await restoreProjectRuntime(imported)
      loadProject(imported)
      rememberOpenProject(imported.id)
      showToast(
        report.ok
          ? `Proyecto "${imported.name}" importado.`
          : `Importado, pero falta media de: ${report.missingAssets.slice(0, 3).join(', ')}.`,
      )
      onClose()
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'No se pudo importar el archivo.')
    } finally {
      setBusy(null)
      setStmprProgress(null)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-sm" onClick={onClose}>
      <div
        className="animate-fade-in flex max-h-[80vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-line bg-panel shadow-[0_30px_90px_-20px_rgba(0,0,0,0.95)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-line-soft px-5 py-3.5">
          <h2 className="text-sm font-semibold text-ink">Proyectos</h2>
          <button type="button" onClick={onClose} aria-label="Cerrar" className="rounded-lg p-1.5 text-ink-faint transition hover:bg-white/5 hover:text-ink">
            <X size={15} />
          </button>
        </div>

        <div className="flex gap-2 border-b border-line-soft px-5 py-3">
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void exportCurrent()}
            className="flex items-center gap-1.5 rounded-lg bg-panel-3 px-3 py-1.5 text-[11px] font-medium text-ink-dim transition hover:text-ink disabled:opacity-50"
            title="Descarga el proyecto actual con todas sus fotos y audio en un solo archivo"
          >
            <FileDown size={13} /> Exportar .stmpr
          </button>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => importInput.current?.click()}
            className="flex items-center gap-1.5 rounded-lg bg-panel-3 px-3 py-1.5 text-[11px] font-medium text-ink-dim transition hover:text-ink disabled:opacity-50"
          >
            <FileUp size={13} /> Importar .stmpr
          </button>
          <input
            ref={importInput}
            type="file"
            accept=".stmpr,application/zip"
            hidden
            onChange={(e) => {
              void importFile(e.target.files?.[0])
              e.target.value = ''
            }}
          />
          <button
            type="button"
            onClick={() => {
              void requestPersistentStorage().then((granted) =>
                showToast(
                  granted
                    ? 'El navegador protegerá este almacenamiento local.'
                    : 'El navegador no concedió almacenamiento persistente (depende de su política).',
                ),
              )
            }}
            className="ml-auto flex items-center gap-1.5 rounded-lg bg-panel-3 px-3 py-1.5 text-[11px] font-medium text-ink-dim transition hover:text-ink"
            title="Pide al navegador que no borre tus proyectos si necesita espacio"
          >
            <Shield size={13} /> Proteger datos
          </button>
        </div>

        {stmprProgress && (
          <div className="border-b border-line-soft px-5 py-2">
            <div className="h-1.5 overflow-hidden rounded-full bg-panel-3">
              <div
                className="h-full rounded-full bg-gradient-to-r from-accent to-accent-2 transition-[width]"
                style={{ width: `${(stmprProgress.done / Math.max(1, stmprProgress.total)) * 100}%` }}
              />
            </div>
            <p className="mt-1 text-[10px] text-ink-faint">
              {stmprProgress.phase === 'writing'
                ? 'Empaquetando'
                : stmprProgress.phase === 'verificando'
                  ? 'Verificando integridad'
                  : 'Escribiendo'}{' '}
              {stmprProgress.done}/{stmprProgress.total}
            </p>
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          {projects === null && (
            <div className="flex justify-center py-8">
              <Loader2 size={18} className="animate-spin text-ink-faint" />
            </div>
          )}
          {projects?.length === 0 && (
            <p className="py-8 text-center text-xs text-ink-faint">
              Todavía no hay proyectos guardados. El proyecto actual se guarda solo mientras trabajas.
            </p>
          )}
          {projects?.map((p) => (
            <div
              key={p.id}
              className={[
                'group mb-1.5 flex items-center gap-3 rounded-xl border px-3 py-2 transition',
                p.id === project.id ? 'border-accent/50 bg-accent/5' : 'border-line-soft bg-panel-2 hover:border-line',
              ].join(' ')}
            >
              <div className="h-12 w-20 shrink-0 overflow-hidden rounded-md bg-black">
                {p.cover && <img src={p.cover} alt="" className="h-full w-full object-cover" />}
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-medium text-ink">
                  {p.name}
                  {p.id === project.id && <span className="ml-2 text-[9px] uppercase text-accent-soft">abierto</span>}
                </p>
                <p className="text-[10px] text-ink-faint">
                  {new Date(p.updatedAt).toLocaleString('es', { dateStyle: 'medium', timeStyle: 'short' })}
                </p>
              </div>
              <div className="flex gap-1 opacity-0 transition group-hover:opacity-100">
                <button type="button" disabled={busy !== null} onClick={() => void open(p.id)} title="Abrir" className="strip-btn">
                  {busy === p.id ? <Loader2 size={13} className="animate-spin" /> : <FolderOpen size={13} />}
                </button>
                <button type="button" disabled={busy !== null} onClick={() => void duplicate(p.id)} title="Duplicar" className="strip-btn">
                  <Copy size={13} />
                </button>
                <button type="button" disabled={busy !== null} onClick={() => void rename(p)} title="Renombrar" className="strip-btn">
                  <Pencil size={13} />
                </button>
                <button
                  type="button"
                  disabled={busy !== null || p.id === project.id}
                  onClick={() => void remove(p)}
                  title={
                    p.id === project.id
                      ? 'No se puede eliminar el proyecto abierto: abre otro primero'
                      : 'Eliminar'
                  }
                  className="strip-btn hover:!text-red-300"
                >
                  <Trash2 size={13} />
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
