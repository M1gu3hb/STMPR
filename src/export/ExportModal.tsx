import { useEffect, useMemo, useRef, useState } from 'react'
import { CheckCircle2, Download, FileImage, FileMusic, Loader2, X, Zap } from 'lucide-react'
import { useStore, projectDuration, hasRenderableContent } from '../state/store.ts'
import { transport } from '../state/transport.ts'
import {
  detectFormat,
  downloadBlob,
  exportVideo,
  safeFilename,
  type ExportHandle,
} from './exporter.ts'
// The heavy backends (mediabunny, zip.js) load on demand so the editor's first
// paint never pays for them.
import type { WebCodecsProgress } from './webcodecsExporter.ts'
import type { PngSequenceHandle } from './pngExport.ts'
import { audioBufferToWav, renderAudioMix } from './audioMixdown.ts'
import { Segmented } from '../ui/primitives'

type Phase = 'idle' | 'running' | 'done' | 'error'

export const EXPORT_RESOLUTIONS = [
  { id: '720p', label: '720p', width: 1280, height: 720, note: 'Rápido · redes' },
  { id: '1080p', label: '1080p', width: 1920, height: 1080, note: 'Recomendado' },
  { id: '4k', label: '4K', width: 3840, height: 2160, note: 'Más lento' },
  { id: 'vertical', label: '9:16', width: 1080, height: 1920, note: 'Shorts · TikTok' },
  { id: 'square', label: '1:1', width: 1080, height: 1080, note: 'Cuadrado' },
] as const

export const EXPORT_FPS_OPTIONS = [6, 8, 10, 12, 15, 24, 25, 30]

type Quality = 'standard' | 'high' | 'maximum'

/** ≥12 Mbps at 1080p standard, 16/25 for high/max; scaled by pixel count. */
function bitrateFor(width: number, height: number, quality: Quality): number {
  const base = { standard: 12_000_000, high: 16_000_000, maximum: 25_000_000 }[quality]
  const scale = (width * height) / (1920 * 1080)
  return Math.round(Math.min(80_000_000, Math.max(3_000_000, base * scale)))
}

export function ExportModal({ onClose }: { onClose: () => void }) {
  const project = useStore((s) => s.project)
  const showToast = useStore((s) => s.showToast)

  const [resolution, setResolution] = useState<string>('1080p')
  const [fps, setFps] = useState<number>(24)
  const [quality, setQuality] = useState<Quality>('high')
  const [phase, setPhase] = useState<Phase>('idle')
  const [progress, setProgress] = useState(0)
  const [phaseLabel, setPhaseLabel] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [resultNote, setResultNote] = useState('')
  const [fastBackend, setFastBackend] = useState<boolean | null>(null)
  const [includeAudio, setIncludeAudio] = useState(true)
  const cancelRef = useRef<(() => void) | null>(null)

  const recorderFormat = useMemo(() => detectFormat(), [])
  const duration = projectDuration(project)
  const exportable = hasRenderableContent(project)
  const preset = EXPORT_RESOLUTIONS.find((r) => r.id === resolution) ?? EXPORT_RESOLUTIONS[1]

  useEffect(() => {
    let alive = true
    void import('./webcodecsExporter.ts')
      // Ask only for what we will actually use: a silent export must not be
      // downgraded to MediaRecorder because there is no *audio* encoder.
      .then((m) => m.webCodecsAvailable(includeAudio && m.hasAudibleContent(project)))
      .then((plan) => {
        if (alive) setFastBackend(plan !== null)
      })
      .catch(() => {
        if (alive) setFastBackend(false)
      })
    return () => {
      alive = false
    }
  }, [includeAudio, project])

  useEffect(() => () => cancelRef.current?.(), [])

  const finish = (blob: Blob, filename: string, note: string) => {
    downloadBlob(blob, filename)
    setResultNote(note)
    setPhase('done')
  }

  const fail = (err: unknown) => {
    setError(err instanceof Error ? err.message : 'La exportación falló.')
    setPhase('error')
  }

  const startVideo = async () => {
    setPhase('running')
    setProgress(0)
    setError(null)
    transport.setPlaying(false)

    const filenameBase = safeFilename(project.name)
    const bitrate = bitrateFor(preset.width, preset.height, quality)

    try {
      if (fastBackend) {
        const { exportWithWebCodecs } = await import('./webcodecsExporter.ts')
        const handle = exportWithWebCodecs(
          project,
          { width: preset.width, height: preset.height, fps, bitrate, includeAudio },
          (p: WebCodecsProgress) => {
            setProgress(p.progress)
            setPhaseLabel(p.phase)
          },
        )
        cancelRef.current = handle.cancel
        const result = await handle.promise
        finish(
          result.blob,
          `${filenameBase}.${result.extension}`,
          `${result.validated.width}×${result.validated.height} · ${result.validated.duration.toFixed(1)}s · ${result.validated.hasAudio ? 'con audio' : 'sin audio'} · contenedor verificado`,
        )
        return
      }

      // Fallback: real-time MediaRecorder (kept from the demo, still honest).
      if (!recorderFormat) {
        throw new Error(
          'Este navegador no permite grabar vídeo (ni WebCodecs ni MediaRecorder). Prueba con Chrome, Edge o Safari recientes.',
        )
      }
      transport.setTime(0)
      setPhaseLabel('grabando en tiempo real')
      const handle: ExportHandle = exportVideo(
        project,
        {
          width: preset.width,
          height: preset.height,
          fps,
          quality: quality === 'standard' ? 'normal' : 'high',
        },
        setProgress,
      )
      cancelRef.current = handle.cancel
      const result = await handle.promise
      finish(result.blob, `${filenameBase}.${result.extension}`, 'Grabado en tiempo real')
    } catch (err) {
      fail(err)
    } finally {
      cancelRef.current = null
    }
  }

  const startFramePng = async () => {
    try {
      const { exportFramePng } = await import('./pngExport.ts')
      const blob = await exportFramePng(project, transport.getTime())
      if (!blob) throw new Error('No se pudo renderizar el frame.')
      downloadBlob(blob, `${safeFilename(project.name)}-frame.png`)
      showToast('Frame actual exportado como PNG.')
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'No se pudo exportar el frame.')
    }
  }

  const startPngSequence = async () => {
    setPhase('running')
    setPhaseLabel('secuencia PNG')
    setError(null)
    try {
      const { exportPngSequence } = await import('./pngExport.ts')
      const handle: PngSequenceHandle = exportPngSequence(project, project.fps, (done, total) =>
        setProgress(done / total),
      )
      cancelRef.current = handle.cancel
      const blob = await handle.promise
      finish(blob, `${safeFilename(project.name)}-frames.zip`, 'Secuencia PNG numerada')
    } catch (err) {
      fail(err)
    } finally {
      cancelRef.current = null
    }
  }

  const startWav = async () => {
    setPhase('running')
    setPhaseLabel('mezclando audio')
    setProgress(0.4)
    setError(null)
    try {
      const mix = await renderAudioMix(project, duration)
      if (!mix) throw new Error('El proyecto no tiene clips de audio que mezclar.')
      finish(audioBufferToWav(mix), `${safeFilename(project.name)}.wav`, 'Mezcla máster WAV 16-bit')
    } catch (err) {
      fail(err)
    }
  }

  const close = () => {
    cancelRef.current?.()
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
          <h2 className="text-sm font-semibold text-ink">Exportar</h2>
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
                <p className="mt-3.5 text-sm font-medium capitalize text-ink">{phaseLabel || 'Exportando…'}</p>
                <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-panel-3">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-accent to-accent-2 transition-[width] duration-150"
                    style={{ width: `${progress * 100}%` }}
                  />
                </div>
                <p className="mt-2 font-mono text-[11px] text-ink-faint">{Math.round(progress * 100)}%</p>
                <button
                  type="button"
                  onClick={() => {
                    cancelRef.current?.()
                    setPhase('idle')
                  }}
                  className="mt-5 rounded-lg border border-line px-4 py-1.5 text-xs text-ink-dim transition hover:text-ink"
                >
                  Cancelar
                </button>
              </>
            ) : (
              <>
                <CheckCircle2 size={30} className="mx-auto text-emerald-400" />
                <p className="mt-3.5 text-sm font-medium text-ink">Exportación completada</p>
                <p className="mt-1 text-[11.5px] text-ink-faint">{resultNote}</p>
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
              {!exportable && (
                <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-[11.5px] leading-relaxed text-amber-300">
                  El proyecto no tiene contenido visual todavía. Añade fotos, video o texto a la
                  línea de tiempo para poder exportar.
                </p>
              )}

              <div>
                <p className="mb-2 text-xs text-ink-dim">Resolución</p>
                <div className="grid grid-cols-5 gap-1.5">
                  {EXPORT_RESOLUTIONS.map((r) => {
                    const active = r.id === resolution
                    return (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => setResolution(r.id)}
                        className={[
                          'rounded-lg border px-1 py-2 text-center transition',
                          active
                            ? 'border-accent bg-accent/12 text-ink'
                            : 'border-line-soft bg-panel-2 text-ink-dim hover:border-line hover:text-ink',
                        ].join(' ')}
                      >
                        <span className="block text-xs font-semibold">{r.label}</span>
                        <span className="mt-0.5 block text-[8.5px] leading-tight text-ink-faint">{r.note}</span>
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
                  options={EXPORT_FPS_OPTIONS.map((f) => ({ value: f, label: String(f) }))}
                />
              </div>

              <div>
                <p className="mb-2 text-xs text-ink-dim">Calidad</p>
                <Segmented
                  size="sm"
                  value={quality}
                  onChange={setQuality}
                  options={[
                    { value: 'standard', label: 'Standard' },
                    { value: 'high', label: 'High' },
                    { value: 'maximum', label: 'Maximum' },
                  ]}
                />
              </div>

              <div>
                <p className="mb-2 text-xs text-ink-dim">Audio</p>
                <Segmented
                  size="sm"
                  value={includeAudio ? 'con' : 'sin'}
                  onChange={(v) => setIncludeAudio(v === 'con')}
                  options={[
                    { value: 'con', label: 'Incluir audio' },
                    { value: 'sin', label: 'Sin audio' },
                  ]}
                />
                <p className="mt-1.5 text-[10.5px] leading-relaxed text-ink-faint">
                  Incluye música, efectos, voz y el audio propio de los vídeos importados
                  cuyo interruptor esté activo en el inspector.
                </p>
              </div>

              <div className="rounded-lg bg-panel-2 px-3 py-2.5 text-[11.5px]">
                <div className="flex items-center justify-between">
                  <span className="text-ink-faint">Motor</span>
                  <span className="flex items-center gap-1 font-mono text-ink-dim">
                    {fastBackend === null ? (
                      'detectando…'
                    ) : fastBackend ? (
                      <>
                        <Zap size={11} className="text-emerald-400" /> WebCodecs (rápido)
                      </>
                    ) : (
                      'MediaRecorder (tiempo real)'
                    )}
                  </span>
                </div>
                <div className="mt-1 flex items-center justify-between">
                  <span className="text-ink-faint">Duración</span>
                  <span className="font-mono text-ink-dim">{duration.toFixed(1)}s</span>
                </div>
                <div className="mt-1 flex items-center justify-between">
                  <span className="text-ink-faint">Bitrate</span>
                  <span className="font-mono text-ink-dim">
                    {(bitrateFor(preset.width, preset.height, quality) / 1_000_000).toFixed(0)} Mbps
                  </span>
                </div>
                <div className="mt-1 flex items-center justify-between">
                  <span className="text-ink-faint">Tamaño estimado</span>
                  <span className="font-mono text-ink-dim">
                    {(
                      (bitrateFor(preset.width, preset.height, quality) * duration) /
                      8 /
                      1024 /
                      1024
                    ).toFixed(0)}{' '}
                    MB aprox.
                  </span>
                </div>
              </div>

              {error && (
                <p className="rounded-lg bg-red-500/10 px-3 py-2 text-[11.5px] text-red-300">{error}</p>
              )}
            </div>

            <div className="flex items-center gap-2 border-t border-line-soft px-5 py-3.5">
              <button
                type="button"
                onClick={() => void startFramePng()}
                disabled={!exportable}
                title="Exporta el frame bajo el playhead como PNG"
                className="flex items-center gap-1.5 rounded-lg bg-panel-3 px-2.5 py-2 text-[11px] text-ink-dim transition hover:text-ink disabled:opacity-40"
              >
                <FileImage size={12} /> PNG
              </button>
              <button
                type="button"
                onClick={() => void startPngSequence()}
                disabled={!exportable}
                title="Todos los frames como PNG numerados en un zip"
                className="flex items-center gap-1.5 rounded-lg bg-panel-3 px-2.5 py-2 text-[11px] text-ink-dim transition hover:text-ink disabled:opacity-40"
              >
                <FileImage size={12} /> Secuencia
              </button>
              <button
                type="button"
                onClick={() => void startWav()}
                disabled={duration <= 0}
                title="Mezcla de audio máster como WAV"
                className="flex items-center gap-1.5 rounded-lg bg-panel-3 px-2.5 py-2 text-[11px] text-ink-dim transition hover:text-ink disabled:opacity-40"
              >
                <FileMusic size={12} /> WAV
              </button>

              <button
                type="button"
                onClick={() => void startVideo()}
                disabled={!exportable || (fastBackend === false && !recorderFormat)}
                className="ml-auto flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-accent to-accent-2 px-4 py-2 text-xs font-semibold text-white shadow-[0_3px_16px_-4px_rgba(99,102,241,0.9)] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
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
