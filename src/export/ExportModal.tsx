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
import {
  estimateExportMemory,
  normaliseRange,
  type ExportFit,
} from './exportGeometry.ts'
import { Segmented } from '../ui/primitives'

type Phase = 'idle' | 'running' | 'done' | 'error'

export const EXPORT_RESOLUTIONS = [
  { id: '720p', label: '720p', width: 1280, height: 720, note: 'Rápido · redes' },
  { id: '1080p', label: '1080p', width: 1920, height: 1080, note: 'Recomendado' },
  { id: '4k', label: '4K', width: 3840, height: 2160, note: 'Más lento' },
  { id: 'vertical', label: '9:16', width: 1080, height: 1920, note: 'Shorts · TikTok' },
  { id: 'square', label: '1:1', width: 1080, height: 1080, note: 'Cuadrado' },
  { id: 'custom', label: 'Otra…', width: 0, height: 0, note: 'Personalizada' },
] as const

function rangeSecondsLabel(inPoint?: number, outPoint?: number): string {
  if (inPoint === undefined || outPoint === undefined) return ''
  return `${Math.max(0, outPoint - inPoint).toFixed(1)}s`
}

/** Clamp + even-align a custom dimension (encoders want even sizes). */
function sanitizeDimension(value: number): number {
  const n = Math.max(16, Math.min(7680, Math.round(value || 0)))
  return n - (n % 2)
}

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
  const [fit, setFit] = useState<ExportFit>('contain')
  const [background, setBackground] = useState('#000000')
  const [alpha, setAlpha] = useState(false)
  const [alphaSupported, setAlphaSupported] = useState(false)
  const [useWorkArea, setUseWorkArea] = useState(false)
  const [streamToDisk, setStreamToDisk] = useState(false)
  const [customW, setCustomW] = useState(1600)
  const [customH, setCustomH] = useState(900)
  const cancelRef = useRef<(() => void) | null>(null)

  const recorderFormat = useMemo(() => detectFormat(), [])
  const duration = projectDuration(project)
  const exportable = hasRenderableContent(project)
  const presetEntry = EXPORT_RESOLUTIONS.find((r) => r.id === resolution) ?? EXPORT_RESOLUTIONS[1]
  const preset =
    presetEntry.id === 'custom'
      ? { ...presetEntry, width: sanitizeDimension(customW), height: sanitizeDimension(customH) }
      : presetEntry

  const hasWorkArea = project.inPoint !== undefined && project.outPoint !== undefined
  const range = normaliseRange(project, duration, useWorkArea && hasWorkArea)
  const rangeSeconds = Math.max(0, range.end - range.start)
  const fsAccessAvailable = typeof window !== 'undefined' && 'showSaveFilePicker' in window

  const memory = estimateExportMemory({
    projectWidth: project.width,
    projectHeight: project.height,
    outWidth: preset.width,
    outHeight: preset.height,
    seconds: rangeSeconds,
    fps,
    bitrate: bitrateFor(preset.width, preset.height, quality),
    includeAudio,
    streaming: streamToDisk && fsAccessAvailable,
  })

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

  useEffect(() => {
    let alive = true
    void import('./webcodecsExporter.ts')
      .then((m) => m.alphaExportAvailable())
      .then((ok) => {
        if (alive) setAlphaSupported(ok)
      })
      .catch(() => {
        if (alive) setAlphaSupported(false)
      })
    return () => {
      alive = false
    }
  }, [])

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
    if (memory.reject) {
      setError(
        `La exportación necesitaría ~${memory.label} de memoria. Baja la resolución, ` +
          'acorta el rango o activa "Guardar en disco".',
      )
      setPhase('error')
      return
    }

    // File System Access needs the user gesture: pick the file BEFORE the
    // long-running part starts.
    let streamHandle: FileSystemFileHandle | undefined
    if (streamToDisk && fsAccessAvailable && fastBackend) {
      try {
        const picker = (
          window as unknown as {
            showSaveFilePicker: (options?: unknown) => Promise<FileSystemFileHandle>
          }
        ).showSaveFilePicker
        streamHandle = await picker({
          suggestedName: `${safeFilename(project.name)}.${alpha ? 'webm' : 'mp4'}`,
          types: [
            {
              description: 'Vídeo',
              accept: { 'video/mp4': ['.mp4'], 'video/webm': ['.webm'] },
            },
          ],
        })
      } catch {
        // User dismissed the picker: fall back to the in-memory download path.
        streamHandle = undefined
      }
    }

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
          {
            width: preset.width,
            height: preset.height,
            fps,
            bitrate,
            includeAudio,
            fit,
            background,
            alpha: alpha && alphaSupported,
            range,
            streamHandle,
          },
          (p: WebCodecsProgress) => {
            setProgress(p.progress)
            setPhaseLabel(p.phase)
          },
        )
        cancelRef.current = handle.cancel
        const result = await handle.promise
        const note = `${result.validated.width}×${result.validated.height} · ${result.validated.duration.toFixed(1)}s · ${result.validated.hasAudio ? 'con audio' : 'sin audio'} · contenedor verificado${alpha && alphaSupported ? ' · transparente' : ''}`
        if (result.streamedToDisk) {
          // Already on disk — no second download needed.
          setResultNote(`${note} · guardado en disco`)
          setPhase('done')
        } else {
          finish(result.blob, `${filenameBase}.${result.extension}`, note)
        }
        return
      }

      // Fallback: real-time MediaRecorder (kept from the demo, still honest).
      if (!recorderFormat) {
        throw new Error(
          'Este navegador no permite grabar vídeo (ni WebCodecs ni MediaRecorder). Prueba con Chrome, Edge o Safari recientes.',
        )
      }
      transport.setTime(range.start)
      setPhaseLabel('grabando en tiempo real')
      const handle: ExportHandle = exportVideo(
        project,
        {
          width: preset.width,
          height: preset.height,
          fps,
          quality: quality === 'standard' ? 'normal' : 'high',
          fit,
          background,
          range,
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
      const blob = await exportFramePng(project, transport.getTime(), {
        width: preset.width,
        height: preset.height,
        fit,
        background: 'transparent',
      })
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
      const handle: PngSequenceHandle = exportPngSequence(
        project,
        project.fps,
        (done, total) => setProgress(done / total),
        { width: preset.width, height: preset.height, fit, background: 'transparent', range },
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
      const mix = await renderAudioMix(project, duration, 48000, range)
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

              {resolution === 'custom' && (
                <div className="flex items-center gap-2">
                  <p className="text-xs text-ink-dim">Tamaño</p>
                  <input
                    type="number"
                    min={16}
                    max={7680}
                    value={customW}
                    onChange={(e) => setCustomW(Number(e.target.value))}
                    onBlur={() => setCustomW(sanitizeDimension(customW))}
                    aria-label="Ancho personalizado"
                    className="w-20 rounded-lg border border-line bg-panel-2 px-2 py-1 font-mono text-[11px] text-ink outline-none"
                  />
                  <span className="text-ink-faint">×</span>
                  <input
                    type="number"
                    min={16}
                    max={7680}
                    value={customH}
                    onChange={(e) => setCustomH(Number(e.target.value))}
                    onBlur={() => setCustomH(sanitizeDimension(customH))}
                    aria-label="Alto personalizado"
                    className="w-20 rounded-lg border border-line bg-panel-2 px-2 py-1 font-mono text-[11px] text-ink outline-none"
                  />
                  <span className="text-[9.5px] text-ink-faint">se redondea a par</span>
                </div>
              )}

              <div>
                <p className="mb-2 text-xs text-ink-dim">Encaje y fondo</p>
                <Segmented
                  size="sm"
                  value={fit}
                  onChange={(v) => setFit(v as ExportFit)}
                  options={[
                    { value: 'contain', label: 'Contener' },
                    { value: 'cover', label: 'Cubrir' },
                    { value: 'stretch', label: 'Estirar' },
                  ]}
                />
                <div className="mt-2 flex items-center gap-2">
                  <span className="text-[10.5px] text-ink-dim">Fondo</span>
                  <input
                    type="color"
                    value={background}
                    disabled={alpha}
                    onChange={(e) => setBackground(e.target.value)}
                    aria-label="Color de fondo"
                    className="h-6 w-9 cursor-pointer rounded border border-line bg-transparent"
                  />
                  <label
                    className={`ml-2 flex items-center gap-1.5 text-[10.5px] ${alphaSupported ? 'text-ink-dim' : 'text-ink-faint opacity-60'}`}
                    title={
                      alphaSupported
                        ? 'WebM VP9 con canal alfa: fondo transparente de verdad'
                        : 'Este navegador no puede codificar WebM con transparencia'
                    }
                  >
                    <input
                      type="checkbox"
                      checked={alpha}
                      disabled={!alphaSupported}
                      onChange={(e) => setAlpha(e.target.checked)}
                      data-testid="alpha-toggle"
                    />
                    WebM transparente
                  </label>
                </div>
              </div>

              <div>
                <p className="mb-2 text-xs text-ink-dim">Rango</p>
                <Segmented
                  size="sm"
                  value={useWorkArea && hasWorkArea ? 'inout' : 'full'}
                  onChange={(v) => setUseWorkArea(v === 'inout')}
                  options={[
                    { value: 'full', label: 'Completo' },
                    {
                      value: 'inout',
                      label: hasWorkArea
                        ? `In→Out (${rangeSecondsLabel(project.inPoint, project.outPoint)})`
                        : 'In→Out (sin marcar)',
                    },
                  ]}
                />
                {!hasWorkArea && useWorkArea && (
                  <p className="mt-1 text-[10px] text-amber-300">
                    Marca el rango con I y O en la línea de tiempo; sin marcas se exporta todo.
                  </p>
                )}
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

              {fsAccessAvailable && (
                <label className="flex items-center gap-2 text-[10.5px] text-ink-dim">
                  <input
                    type="checkbox"
                    checked={streamToDisk}
                    onChange={(e) => setStreamToDisk(e.target.checked)}
                    data-testid="stream-toggle"
                  />
                  Guardar en disco mientras se exporta (recomendado para 4K o proyectos largos)
                </label>
              )}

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
                  <span className="font-mono text-ink-dim">
                    {rangeSeconds.toFixed(1)}s{rangeSeconds < duration ? ` de ${duration.toFixed(1)}s` : ''}
                  </span>
                </div>
                <div className="mt-1 flex items-center justify-between">
                  <span className="text-ink-faint">Memoria estimada</span>
                  <span
                    className={`font-mono ${memory.reject ? 'text-red-400' : memory.warn ? 'text-amber-300' : 'text-ink-dim'}`}
                    data-testid="memory-estimate"
                    title="Estimación de pico de memoria durante la exportación"
                  >
                    ~{memory.label}
                    {memory.reject ? ' · demasiado' : memory.warn ? ' · alto' : ''}
                  </span>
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
