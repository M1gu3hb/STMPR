import { useEffect, useMemo, useRef, useState } from 'react'
import { CheckCircle2, Download, Loader2, X } from 'lucide-react'
import { useStore, projectDuration } from '../state/store'
import { transport } from '../state/transport'
import {
  EXPORT_FPS,
  RESOLUTIONS,
  detectFormat,
  downloadBlob,
  exportVideo,
  safeFilename,
  type ExportHandle,
  type ExportQuality,
} from './exporter'
import { Segmented } from '../ui/primitives'

type Phase = 'idle' | 'running' | 'done' | 'error'

export function ExportModal({ onClose }: { onClose: () => void }) {
  const project = useStore((s) => s.project)
  const [resolution, setResolution] = useState<string>('1080p')
  const [fps, setFps] = useState<number>(project.fps >= 24 ? 24 : 24)
  const [quality, setQuality] = useState<ExportQuality>('high')
  const [phase, setPhase] = useState<Phase>('idle')
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const handleRef = useRef<ExportHandle | null>(null)

  const format = useMemo(() => detectFormat(), [])
  const duration = projectDuration(project)
  const preset = RESOLUTIONS.find((r) => r.id === resolution) ?? RESOLUTIONS[1]

  // Cancel a running export if the modal is torn down.
  useEffect(() => () => handleRef.current?.cancel(), [])

  const start = async () => {
    if (!format) return
    setPhase('running')
    setProgress(0)
    setError(null)
    // Playback and export would fight over the audio graph.
    transport.setPlaying(false)
    transport.setTime(0)

    const handle = exportVideo(
      project,
      { width: preset.width, height: preset.height, fps, quality },
      setProgress,
    )
    handleRef.current = handle

    try {
      const result = await handle.promise
      downloadBlob(result.blob, `${safeFilename(project.name)}.${result.extension}`)
      setPhase('done')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'La exportación falló.')
      setPhase('error')
    } finally {
      handleRef.current = null
    }
  }

  const close = () => {
    handleRef.current?.cancel()
    onClose()
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-sm"
      onClick={phase === 'running' ? undefined : close}
    >
      <div
        className="animate-fade-in relative w-full max-w-md overflow-hidden rounded-2xl border border-line bg-panel shadow-[0_30px_90px_-20px_rgba(0,0,0,0.95)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-line-soft px-5 py-3.5">
          <h2 className="text-sm font-semibold text-ink">Exportar vídeo</h2>
          <button
            type="button"
            onClick={close}
            disabled={phase === 'running'}
            aria-label="Cerrar"
            className="rounded-lg p-1.5 text-ink-faint transition hover:bg-white/5 hover:text-ink disabled:opacity-30"
          >
            <X size={15} />
          </button>
        </div>

        {phase === 'running' || phase === 'done' ? (
          <div className="px-5 py-8 text-center">
            {phase === 'running' ? (
              <>
                <Loader2 size={30} className="mx-auto animate-spin text-accent-soft" />
                <p className="mt-3.5 text-sm font-medium text-ink">Grabando tu película…</p>
                <p className="mt-1 text-[11.5px] text-ink-faint">
                  La grabación ocurre en tiempo real: unos {Math.ceil(duration)} segundos.
                </p>
                <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-panel-3">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-accent to-accent-2 transition-[width] duration-150"
                    style={{ width: `${progress * 100}%` }}
                  />
                </div>
                <p className="mt-2 font-mono text-[11px] text-ink-faint">
                  {Math.round(progress * 100)}%
                </p>
                <button
                  type="button"
                  onClick={close}
                  className="mt-5 rounded-lg border border-line px-4 py-1.5 text-xs text-ink-dim transition hover:text-ink"
                >
                  Cancelar
                </button>
              </>
            ) : (
              <>
                <CheckCircle2 size={30} className="mx-auto text-emerald-400" />
                <p className="mt-3.5 text-sm font-medium text-ink">Exportación completada</p>
                <p className="mt-1 text-[11.5px] text-ink-faint">
                  El archivo se ha descargado en tu equipo.
                </p>
                <button
                  type="button"
                  onClick={close}
                  className="mt-5 rounded-lg bg-gradient-to-r from-accent to-accent-2 px-5 py-2 text-xs font-semibold text-white transition hover:brightness-110"
                >
                  Cerrar
                </button>
              </>
            )}
          </div>
        ) : (
          <>
            <div className="flex flex-col gap-4 px-5 py-4">
              <div>
                <p className="mb-2 text-xs text-ink-dim">Resolución</p>
                <div className="grid grid-cols-3 gap-2">
                  {RESOLUTIONS.map((r) => {
                    const active = r.id === resolution
                    return (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => setResolution(r.id)}
                        className={[
                          'rounded-lg border px-2 py-2.5 text-center transition',
                          active
                            ? 'border-accent bg-accent/12 text-ink'
                            : 'border-line-soft bg-panel-2 text-ink-dim hover:border-line hover:text-ink',
                        ].join(' ')}
                      >
                        <span className="block text-sm font-semibold">{r.label}</span>
                        <span className="mt-0.5 block text-[9.5px] leading-tight text-ink-faint">
                          {r.note}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </div>

              <div>
                <p className="mb-2 text-xs text-ink-dim">FPS</p>
                <Segmented
                  size="sm"
                  value={fps}
                  onChange={setFps}
                  options={EXPORT_FPS.map((f) => ({ value: f, label: String(f) }))}
                />
              </div>

              <div>
                <p className="mb-2 text-xs text-ink-dim">Calidad</p>
                <Segmented
                  size="sm"
                  value={quality}
                  onChange={setQuality}
                  options={[
                    { value: 'normal', label: 'Normal' },
                    { value: 'high', label: 'Alta' },
                  ]}
                />
              </div>

              <div className="rounded-lg bg-panel-2 px-3 py-2.5">
                <div className="flex items-center justify-between text-[11.5px]">
                  <span className="text-ink-faint">Formato</span>
                  <span className="font-mono text-ink-dim">
                    {format ? (format.isMp4 ? 'MP4 (H.264)' : 'WebM (VP9)') : 'No disponible'}
                  </span>
                </div>
                <div className="mt-1 flex items-center justify-between text-[11.5px]">
                  <span className="text-ink-faint">Duración</span>
                  <span className="font-mono text-ink-dim">{duration.toFixed(1)}s</span>
                </div>
                {format && !format.isMp4 && (
                  <p className="mt-2 text-[10.5px] leading-relaxed text-ink-faint">
                    Este navegador graba en WebM. Se abre en cualquier reproductor moderno y se
                    importa sin problema en cualquier editor. Chrome y Edge recientes graban MP4
                    directamente.
                  </p>
                )}
              </div>

              {error && (
                <p className="rounded-lg bg-red-500/10 px-3 py-2 text-[11.5px] text-red-300">
                  {error}
                </p>
              )}
              {!format && (
                <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-[11.5px] text-amber-300">
                  Este navegador no permite grabar vídeo desde la web. Prueba con Chrome, Edge o
                  Safari recientes.
                </p>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-line-soft px-5 py-3.5">
              <button
                type="button"
                onClick={close}
                className="rounded-lg px-3.5 py-2 text-xs text-ink-dim transition hover:text-ink"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={start}
                disabled={!format}
                className="flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-accent to-accent-2 px-4 py-2 text-xs font-semibold text-white shadow-[0_3px_16px_-4px_rgba(99,102,241,0.9)] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Download size={14} /> Exportar vídeo
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
