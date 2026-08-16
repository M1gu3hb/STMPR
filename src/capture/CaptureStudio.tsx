/**
 * Stop-motion capture studio.
 *
 * Live camera preview with the aids an animator actually uses: onion skin over the
 * last frames, rule-of-thirds grid, countdown, intervalometer and spacebar capture.
 * Captured photos become FrameItems of a sequence asset immediately — the same
 * editable entity as imported photographs.
 *
 * The preview can be mirrored for ergonomics, but capture always stores the
 * unmirrored image. All controls shown are controls that exist; no fake ISO/focus.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Camera,
  Grid3x3,
  Layers,
  Loader2,
  RotateCcw,
  FlipHorizontal,
  Timer,
  X,
  Zap,
} from 'lucide-react'
import { useStore, uid, findAsset } from '../state/store.ts'
import type { FrameItem, MediaAsset } from '../state/types.ts'
import { blobStore } from '../media/assetRegistry.ts'
import { makeThumbnail, thumbnailStore } from '../media/thumbnails.ts'
import { persistBlob, persistThumbnail } from '../persistence/projectRepository.ts'
import { getAudioContext, resumeAudio } from '../audio/engine.ts'
import { getDecoded, ensureDecoded } from '../media/assetRegistry.ts'

const RESOLUTIONS = [
  { label: '1280×720', width: 1280, height: 720 },
  { label: '1920×1080', width: 1920, height: 1080 },
  { label: '640×480', width: 640, height: 480 },
]

const COUNTDOWNS = [0, 2, 5, 10]

/** Short synthesized shutter click — generated, like every other sound here. */
function playShutter() {
  try {
    const ctx = getAudioContext()
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.frequency.value = 1800
    gain.gain.setValueAtTime(0.12, ctx.currentTime)
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.05)
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start()
    osc.stop(ctx.currentTime + 0.06)
  } catch {
    /* no audio — capture still works */
  }
}

type PermissionState = 'idle' | 'requesting' | 'granted' | 'denied'

export function CaptureStudio({ onClose }: { onClose: () => void }) {
  const project = useStore((s) => s.project)
  const addAssets = useStore((s) => s.addAssets)
  const updateFrames = useStore((s) => s.updateFrames)
  const setFrameEditorAsset = useStore((s) => s.setFrameEditorAsset)
  const frameEditorAssetId = useStore((s) => s.frameEditorAssetId)
  const showToast = useStore((s) => s.showToast)

  const videoRef = useRef<HTMLVideoElement>(null)
  const overlayRef = useRef<HTMLCanvasElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const targetAssetRef = useRef<string | null>(null)

  const [permission, setPermission] = useState<PermissionState>('idle')
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [deviceId, setDeviceId] = useState<string>('')
  const [resolution, setResolution] = useState(0)
  const [mirror, setMirror] = useState(false)
  const [grid, setGrid] = useState(true)
  const [onion, setOnion] = useState(1) // 0 | 1 | 2 previous frames
  const [countdown, setCountdown] = useState(0)
  const [countdownLeft, setCountdownLeft] = useState<number | null>(null)
  const [intervalSec, setIntervalSec] = useState(0)
  const [shutterSound, setShutterSound] = useState(true)
  const [capturing, setCapturing] = useState(false)
  const [captured, setCaptured] = useState(0)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  /** The sequence asset receiving captures (existing selection or a new one). */
  const resolveTargetAsset = useCallback((): string => {
    if (targetAssetRef.current) return targetAssetRef.current
    const existing = frameEditorAssetId ? findAsset(project, frameEditorAssetId) : undefined
    if (existing?.frames) {
      targetAssetRef.current = existing.id
      return existing.id
    }
    const id = uid('asset')
    const asset: MediaAsset = {
      id,
      kind: 'sequence',
      name: `Captura ${new Date().toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' })}`,
      frames: [],
      frameCount: 0,
    }
    addAssets([asset])
    setFrameEditorAsset(id)
    targetAssetRef.current = id
    return id
  }, [frameEditorAssetId, project, addAssets, setFrameEditorAsset])

  const stopStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
  }, [])

  const startStream = useCallback(
    async (device: string, resIndex: number) => {
      stopStream()
      setPermission('requesting')
      setErrorMsg(null)
      const res = RESOLUTIONS[resIndex]
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            ...(device ? { deviceId: { exact: device } } : {}),
            width: { ideal: res.width },
            height: { ideal: res.height },
          },
          audio: false,
        })
        streamRef.current = stream
        if (videoRef.current) {
          videoRef.current.srcObject = stream
          await videoRef.current.play().catch(() => {})
        }
        setPermission('granted')
        // Labels only become available after permission.
        const all = await navigator.mediaDevices.enumerateDevices()
        setDevices(all.filter((d) => d.kind === 'videoinput'))
      } catch (err) {
        setPermission('denied')
        setErrorMsg(
          err instanceof DOMException && err.name === 'NotAllowedError'
            ? 'Permiso de cámara denegado. Actívalo en la barra de direcciones del navegador y vuelve a intentarlo.'
            : 'No se pudo abrir la cámara. ¿Está siendo usada por otra aplicación?',
        )
      }
    },
    [stopStream],
  )

  useEffect(() => {
    // Deferred so the modal paints its frame before the permission prompt fires.
    const id = setTimeout(() => void startStream('', 0), 0)
    return () => {
      clearTimeout(id)
      stopStream()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Onion skin + grid overlay, repainted continuously over the live preview.
  useEffect(() => {
    let raf = 0
    const draw = () => {
      raf = requestAnimationFrame(draw)
      const canvas = overlayRef.current
      const video = videoRef.current
      if (!canvas || !video || video.readyState < 2) return
      if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
        canvas.width = video.videoWidth
        canvas.height = video.videoHeight
      }
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      const { width: w, height: h } = canvas
      ctx.clearRect(0, 0, w, h)

      // Onion skin: previous frames ghosted on top (mirrored with the preview so
      // they stay aligned with what the animator sees).
      if (onion > 0 && targetAssetRef.current) {
        const asset = findAsset(useStore.getState().project, targetAssetRef.current)
        const frames = asset?.frames ?? []
        const ghosts = frames.slice(-onion)
        ghosts.forEach((frame, i) => {
          const bitmap = getDecoded(frame.blobId)
          if (!bitmap) {
            void ensureDecoded(frame.blobId)
            return
          }
          ctx.save()
          if (mirror) {
            ctx.translate(w, 0)
            ctx.scale(-1, 1)
          }
          ctx.globalAlpha = ghosts.length === 2 && i === 0 ? 0.14 : 0.3
          ctx.drawImage(bitmap, 0, 0, w, h)
          ctx.restore()
        })
      }

      if (grid) {
        ctx.strokeStyle = 'rgba(255,255,255,0.28)'
        ctx.lineWidth = Math.max(1, w / 1280)
        for (let i = 1; i <= 2; i++) {
          ctx.beginPath()
          ctx.moveTo((w / 3) * i, 0)
          ctx.lineTo((w / 3) * i, h)
          ctx.stroke()
          ctx.beginPath()
          ctx.moveTo(0, (h / 3) * i)
          ctx.lineTo(w, (h / 3) * i)
          ctx.stroke()
        }
        // Centre cross.
        ctx.strokeStyle = 'rgba(255,255,255,0.45)'
        ctx.beginPath()
        ctx.moveTo(w / 2 - w * 0.015, h / 2)
        ctx.lineTo(w / 2 + w * 0.015, h / 2)
        ctx.moveTo(w / 2, h / 2 - w * 0.015)
        ctx.lineTo(w / 2, h / 2 + w * 0.015)
        ctx.stroke()
      }
    }
    raf = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(raf)
  }, [grid, onion, mirror])

  const captureNow = useCallback(async () => {
    const video = videoRef.current
    if (!video || video.readyState < 2 || capturing) return
    setCapturing(true)
    try {
      const canvas = document.createElement('canvas')
      canvas.width = video.videoWidth
      canvas.height = video.videoHeight
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      // Capture is always unmirrored — mirroring is a preview-only aid.
      ctx.drawImage(video, 0, 0)

      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/jpeg', 0.92),
      )
      if (!blob) {
        showToast('No se pudo capturar el frame.')
        return
      }

      const blobId = uid('blob')
      blobStore.put(blobId, blob)
      const thumb = makeThumbnail(canvas, canvas.width, canvas.height)
      thumbnailStore.set(blobId, thumb)
      // A capture is not "taken" until the photograph is on disk.
      const [photoOk, thumbOk] = await Promise.all([
        persistBlob(blobId, blob),
        persistThumbnail(blobId, thumb),
      ])
      if (!photoOk || !thumbOk) {
        showToast(
          'La foto se capturó pero NO se pudo guardar en disco (¿sin espacio?). ' +
            'Libera espacio y reintenta desde la barra superior.',
        )
      }

      const assetId = resolveTargetAsset()
      const frame: FrameItem = { id: uid('frame'), blobId, hold: 1, enabled: true }
      updateFrames(assetId, (fs) => [...fs, frame])
      // First capture also becomes the bin thumbnail.
      if (!thumbnailStore.get(assetId)) {
        thumbnailStore.set(assetId, thumb)
        await persistThumbnail(assetId, thumb)
      }
      setCaptured((c) => c + 1)
      if (shutterSound) {
        void resumeAudio().then(playShutter)
      }
    } finally {
      setCapturing(false)
    }
  }, [capturing, resolveTargetAsset, updateFrames, showToast, shutterSound])

  const capture = useCallback(() => {
    if (countdownLeft !== null) return
    if (countdown === 0) {
      void captureNow()
      return
    }
    setCountdownLeft(countdown)
  }, [countdown, countdownLeft, captureNow])

  // Countdown ticker — every step happens asynchronously inside the timeout.
  useEffect(() => {
    if (countdownLeft === null) return
    const id = setTimeout(() => {
      if (countdownLeft <= 1) {
        setCountdownLeft(null)
        void captureNow()
      } else {
        setCountdownLeft(countdownLeft - 1)
      }
    }, 1000)
    return () => clearTimeout(id)
  }, [countdownLeft, captureNow])

  // Intervalometer.
  useEffect(() => {
    if (intervalSec <= 0 || permission !== 'granted') return
    const id = setInterval(() => void captureNow(), intervalSec * 1000)
    return () => clearInterval(id)
  }, [intervalSec, permission, captureNow])

  // Spacebar captures; Escape closes.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return
      if (e.code === 'Space') {
        e.preventDefault()
        e.stopPropagation()
        capture()
      } else if (e.code === 'Escape') {
        onClose()
      }
    }
    // Capture phase so the editor's global Space=play shortcut never fires here.
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [capture, onClose])

  const undoLast = () => {
    const assetId = targetAssetRef.current
    if (!assetId || captured === 0) return
    updateFrames(assetId, (fs) => fs.slice(0, -1))
    setCaptured((c) => Math.max(0, c - 1))
  }

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black/92 backdrop-blur-sm">
      {/* Header */}
      <div className="flex shrink-0 items-center gap-3 border-b border-line-soft bg-panel px-4 py-2.5">
        <Camera size={15} className="text-accent-soft" />
        <h2 className="text-sm font-semibold text-ink">Estudio de captura</h2>
        <span className="rounded-md bg-panel-3 px-2 py-0.5 font-mono text-[11px] text-ink-dim">
          {captured} frames capturados
        </span>
        <button
          type="button"
          onClick={onClose}
          className="ml-auto flex items-center gap-1.5 rounded-lg bg-panel-3 px-3 py-1.5 text-xs text-ink-dim transition hover:text-ink"
        >
          <X size={13} /> Cerrar (Esc)
        </button>
      </div>

      {/* Live view */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center p-4">
        {permission === 'denied' ? (
          <div className="max-w-md text-center">
            <Camera size={28} className="mx-auto mb-3 text-ink-faint" />
            <p className="text-sm leading-relaxed text-ink-dim">{errorMsg}</p>
            <button
              type="button"
              onClick={() => void startStream(deviceId, resolution)}
              className="mt-4 rounded-lg bg-gradient-to-r from-accent to-accent-2 px-4 py-2 text-xs font-semibold text-white"
            >
              Reintentar
            </button>
          </div>
        ) : (
          <div className="relative max-h-full overflow-hidden rounded-xl border border-line-soft bg-black">
            <video
              ref={videoRef}
              playsInline
              muted
              className="max-h-[62vh] w-auto"
              style={mirror ? { transform: 'scaleX(-1)' } : undefined}
            />
            <canvas ref={overlayRef} className="pointer-events-none absolute inset-0 h-full w-full" />
            {permission === 'requesting' && (
              <div className="absolute inset-0 flex items-center justify-center bg-black/60">
                <Loader2 size={22} className="animate-spin text-accent-soft" />
              </div>
            )}
            {countdownLeft !== null && countdownLeft > 0 && (
              <div className="absolute inset-0 flex items-center justify-center">
                <span className="rounded-full bg-black/70 px-8 py-6 text-6xl font-bold text-white">
                  {countdownLeft}
                </span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Controls */}
      <div className="shrink-0 border-t border-line-soft bg-panel px-4 py-3">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-center gap-x-5 gap-y-2">
          <label className="flex items-center gap-2 text-[11px] text-ink-dim">
            Cámara
            <select
              value={deviceId}
              onChange={(e) => {
                setDeviceId(e.target.value)
                void startStream(e.target.value, resolution)
              }}
              className="max-w-[160px] rounded-lg border border-line bg-panel-2 px-2 py-1.5 text-[11px] text-ink outline-none"
            >
              <option value="">Predeterminada</option>
              {devices.map((d, i) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label || `Cámara ${i + 1}`}
                </option>
              ))}
            </select>
          </label>

          <label className="flex items-center gap-2 text-[11px] text-ink-dim">
            Resolución
            <select
              value={resolution}
              onChange={(e) => {
                const idx = Number(e.target.value)
                setResolution(idx)
                void startStream(deviceId, idx)
              }}
              className="rounded-lg border border-line bg-panel-2 px-2 py-1.5 text-[11px] text-ink outline-none"
            >
              {RESOLUTIONS.map((r, i) => (
                <option key={r.label} value={i}>
                  {r.label}
                </option>
              ))}
            </select>
          </label>

          <label className="flex items-center gap-1.5 text-[11px] text-ink-dim" title="Cuenta regresiva antes de capturar">
            <Timer size={12} />
            <select
              value={countdown}
              onChange={(e) => setCountdown(Number(e.target.value))}
              className="rounded-lg border border-line bg-panel-2 px-2 py-1.5 text-[11px] text-ink outline-none"
            >
              {COUNTDOWNS.map((c) => (
                <option key={c} value={c}>
                  {c === 0 ? 'Sin cuenta' : `${c} s`}
                </option>
              ))}
            </select>
          </label>

          <label className="flex items-center gap-1.5 text-[11px] text-ink-dim" title="Captura automática cada N segundos">
            Intervalo
            <select
              value={intervalSec}
              onChange={(e) => setIntervalSec(Number(e.target.value))}
              className="rounded-lg border border-line bg-panel-2 px-2 py-1.5 text-[11px] text-ink outline-none"
            >
              <option value={0}>Apagado</option>
              {[2, 3, 5, 10, 15].map((s) => (
                <option key={s} value={s}>
                  {s} s
                </option>
              ))}
            </select>
          </label>

          <button
            type="button"
            onClick={() => setOnion((o) => (o + 1) % 3)}
            title="Onion skin: superpone los últimos frames capturados"
            className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] transition ${onion > 0 ? 'bg-accent/20 text-accent-soft' : 'bg-panel-3 text-ink-dim hover:text-ink'}`}
          >
            <Layers size={12} /> Onion ×{onion}
          </button>
          <button
            type="button"
            onClick={() => setGrid((g) => !g)}
            title="Cuadrícula 3×3 y centro"
            className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] transition ${grid ? 'bg-accent/20 text-accent-soft' : 'bg-panel-3 text-ink-dim hover:text-ink'}`}
          >
            <Grid3x3 size={12} /> Grid
          </button>
          <button
            type="button"
            onClick={() => setMirror((m) => !m)}
            title="Espeja solo la vista previa; la foto se guarda sin espejar"
            className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] transition ${mirror ? 'bg-accent/20 text-accent-soft' : 'bg-panel-3 text-ink-dim hover:text-ink'}`}
          >
            <FlipHorizontal size={12} /> Espejo
          </button>
          <button
            type="button"
            onClick={() => setShutterSound((s) => !s)}
            title="Sonido de obturador"
            className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] transition ${shutterSound ? 'bg-accent/20 text-accent-soft' : 'bg-panel-3 text-ink-dim hover:text-ink'}`}
          >
            <Zap size={12} /> Clic
          </button>

          <button
            type="button"
            onClick={undoLast}
            disabled={captured === 0}
            title="Deshacer última captura"
            className="flex items-center gap-1.5 rounded-lg bg-panel-3 px-2.5 py-1.5 text-[11px] text-ink-dim transition hover:text-ink disabled:opacity-30"
          >
            <RotateCcw size={12} /> Deshacer
          </button>

          <button
            type="button"
            onClick={capture}
            disabled={permission !== 'granted' || capturing || countdownLeft !== null}
            className="flex h-12 w-12 items-center justify-center rounded-full bg-gradient-to-br from-red-500 to-red-600 text-white shadow-[0_4px_18px_-4px_rgba(239,68,68,0.9)] transition hover:brightness-110 disabled:opacity-40"
            title="Capturar frame (Espacio)"
          >
            {capturing ? <Loader2 size={18} className="animate-spin" /> : <Camera size={18} />}
          </button>
        </div>
        <p className="mt-1.5 text-center text-[10px] text-ink-faint">
          Espacio captura · los frames van a la secuencia activa de la tira inferior
        </p>
      </div>
    </div>
  )
}
