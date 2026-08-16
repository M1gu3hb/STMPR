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
  Activity,
  Camera,
  Crop,
  Focus,
  Grid3x3,
  Layers,
  Loader2,
  Maximize2,
  RotateCcw,
  FlipHorizontal,
  Timer,
  X,
  Zap,
} from 'lucide-react'
import {
  SAFE_AREA_MODES,
  applyCameraSetting,
  computeHistogram,
  computePeakingMask,
  computeZebraMask,
  drawHistogram,
  drawSafeArea,
  readCameraControls,
  type CameraControls,
  type SafeAreaMode,
} from './captureAids.ts'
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

/**
 * Where a new capture lands: right after the last selected frame of the target
 * sequence (mid-sequence retakes), or appended at the end. This is also what
 * gives the onion overlay a real "next frame" to ghost.
 */
function insertionIndexFor(
  frames: readonly { id: string }[],
  selectedFrameIds: readonly string[],
): number {
  let last = -1
  for (let i = 0; i < frames.length; i++) {
    if (selectedFrameIds.includes(frames[i].id)) last = i
  }
  return last >= 0 ? last + 1 : frames.length
}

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
  const [controls, setControls] = useState<CameraControls>({})
  const [actualRes, setActualRes] = useState('')
  const [histogram, setHistogram] = useState(false)
  const [zebras, setZebras] = useState(false)
  const [peaking, setPeaking] = useState(false)
  const [safeArea, setSafeArea] = useState<SafeAreaMode>('off')
  const [onionOpacity, setOnionOpacity] = useState(0.3)
  const [onionTint, setOnionTint] = useState<'none' | 'redgreen'>('none')
  const [lastThumb, setLastThumb] = useState<string | null>(null)
  const histCanvasRef = useRef<HTMLCanvasElement>(null)
  const samplerRef = useRef<HTMLCanvasElement | null>(null)
  const zebraMaskRef = useRef<HTMLCanvasElement | null>(null)
  const peakMaskRef = useRef<HTMLCanvasElement | null>(null)
  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null)
  const shellRef = useRef<HTMLDivElement>(null)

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

        // Real device envelope: capability-driven sliders and the EFFECTIVE
        // resolution (what the hardware granted, not what was requested).
        const track = stream.getVideoTracks()[0]
        if (track) {
          setControls(readCameraControls(track))
          const settings = track.getSettings()
          setActualRes(settings.width && settings.height ? `${settings.width}×${settings.height}` : '')
          // A camera unplugged mid-session must not fail silently.
          track.onended = () => {
            setPermission('denied')
            setErrorMsg('La cámara se desconectó. Conéctala de nuevo y reintenta.')
          }
        }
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

    // Plugging or unplugging a camera refreshes the selector.
    const onDeviceChange = () => {
      void navigator.mediaDevices
        .enumerateDevices()
        .then((all) => setDevices(all.filter((d) => d.kind === 'videoinput')))
    }
    navigator.mediaDevices.addEventListener?.('devicechange', onDeviceChange)

    return () => {
      clearTimeout(id)
      stopStream()
      navigator.mediaDevices.removeEventListener?.('devicechange', onDeviceChange)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Wake lock: capture sessions are long and hands-off; the screen must not
  // sleep mid-shot. Best effort — the API needs HTTPS and may be refused.
  useEffect(() => {
    let released = false
    const acquire = async () => {
      try {
        const nav = navigator as Navigator & {
          wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> }
        }
        if (!nav.wakeLock) return
        const lock = await nav.wakeLock.request('screen')
        if (released) void lock.release()
        else wakeLockRef.current = lock
      } catch {
        /* denied or unsupported — capture still works */
      }
    }
    void acquire()
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void acquire()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      released = true
      document.removeEventListener('visibilitychange', onVisibility)
      void wakeLockRef.current?.release().catch(() => undefined)
      wakeLockRef.current = null
    }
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

      // Onion skin: previous frames ghosted on top — and, when capturing into the
      // middle of an existing sequence, the NEXT frame too. Opacity and an
      // optional red/green tint are configurable.
      if (onion > 0 && targetAssetRef.current) {
        const state = useStore.getState()
        const asset = findAsset(state.project, targetAssetRef.current)
        const frames = asset?.frames ?? []
        const insertAt = insertionIndexFor(frames, state.selectedFrameIds)

        const drawGhost = (blobId: string, alpha: number, tint: 'prev' | 'next') => {
          const bitmap = getDecoded(blobId)
          if (!bitmap) {
            void ensureDecoded(blobId)
            return
          }
          ctx.save()
          if (mirror) {
            ctx.translate(w, 0)
            ctx.scale(-1, 1)
          }
          ctx.globalAlpha = alpha
          ctx.drawImage(bitmap, 0, 0, w, h)
          if (onionTint === 'redgreen') {
            // Classic onion colouring: previous red, next green.
            ctx.globalCompositeOperation = 'source-atop'
            ctx.globalAlpha = alpha * 0.5
            ctx.fillStyle = tint === 'prev' ? 'rgba(255,60,60,1)' : 'rgba(60,220,120,1)'
            ctx.fillRect(0, 0, w, h)
          }
          ctx.restore()
          ctx.globalCompositeOperation = 'source-over'
        }

        const prev = frames.slice(Math.max(0, insertAt - onion), insertAt)
        prev.forEach((frame, i) => {
          drawGhost(frame.blobId, onionOpacity * (i === prev.length - 1 ? 1 : 0.45), 'prev')
        })
        // Next-frame ghost exists when inserting before the end of the sequence.
        if (insertAt < frames.length) {
          drawGhost(frames[insertAt].blobId, onionOpacity * 0.8, 'next')
        }
      }

      // Exposure zebras + focus peaking, analysed on a small sample and stretched
      // back with smoothing off, like a field monitor.
      samplerRef.current ??= document.createElement('canvas')
      if (zebras) {
        zebraMaskRef.current ??= document.createElement('canvas')
        const phase = Math.floor(performance.now() / 90)
        if (computeZebraMask(video, samplerRef.current, zebraMaskRef.current, 0.95, phase)) {
          ctx.save()
          if (mirror) {
            ctx.translate(w, 0)
            ctx.scale(-1, 1)
          }
          ctx.imageSmoothingEnabled = false
          ctx.drawImage(zebraMaskRef.current, 0, 0, w, h)
          ctx.restore()
        }
      }
      if (peaking) {
        peakMaskRef.current ??= document.createElement('canvas')
        if (computePeakingMask(video, samplerRef.current, peakMaskRef.current)) {
          ctx.save()
          if (mirror) {
            ctx.translate(w, 0)
            ctx.scale(-1, 1)
          }
          ctx.imageSmoothingEnabled = false
          ctx.drawImage(peakMaskRef.current, 0, 0, w, h)
          ctx.restore()
        }
      }

      drawSafeArea(ctx, w, h, safeArea)

      if (histogram && histCanvasRef.current && samplerRef.current) {
        const sctx = samplerRef.current.getContext('2d', { willReadFrequently: true })
        if (sctx && samplerRef.current.width > 0) {
          try {
            const image = sctx.getImageData(
              0,
              0,
              samplerRef.current.width,
              samplerRef.current.height,
            )
            drawHistogram(histCanvasRef.current, computeHistogram(image))
          } catch {
            /* tainted or zero-sized sample */
          }
        } else {
          // No zebra/peaking sampling this frame: sample explicitly.
          const tmp = samplerRef.current
          const c2 = tmp.getContext('2d', { willReadFrequently: true })
          if (c2 && video.videoWidth) {
            const sh = Math.max(2, Math.round((video.videoHeight / video.videoWidth) * 160))
            if (tmp.width !== 160 || tmp.height !== sh) {
              tmp.width = 160
              tmp.height = sh
            }
            c2.drawImage(video, 0, 0, 160, sh)
            try {
              drawHistogram(histCanvasRef.current, computeHistogram(c2.getImageData(0, 0, 160, sh)))
            } catch {
              /* ignore */
            }
          }
        }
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
  }, [grid, onion, mirror, onionOpacity, onionTint, zebras, peaking, safeArea, histogram])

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
      const selectedIds = useStore.getState().selectedFrameIds
      updateFrames(assetId, (fs) => {
        const at = insertionIndexFor(fs, selectedIds)
        return [...fs.slice(0, at), frame, ...fs.slice(at)]
      })
      setLastThumb(thumb)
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
    // The frame removed is the one the last capture inserted (cursor-aware, not
    // blindly the last of the list). Its blob stays reachable through undo and is
    // collected later by the GC — no leak, no risky immediate delete.
    const selectedIds = useStore.getState().selectedFrameIds
    updateFrames(assetId, (fs) => {
      const at = insertionIndexFor(fs, selectedIds)
      const removeAt = Math.max(0, at - 1)
      return fs.filter((_, i) => i !== removeAt)
    })
    setCaptured((c) => Math.max(0, c - 1))
    setLastThumb(null)
  }

  return (
    <div ref={shellRef} className="fixed inset-0 z-50 flex flex-col bg-black/92 backdrop-blur-sm">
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
            {histogram && (
              <canvas
                ref={histCanvasRef}
                width={150}
                height={64}
                data-testid="histogram-canvas"
                className="absolute right-2 top-2 rounded-md border border-white/15"
              />
            )}
            {lastThumb && (
              <div className="absolute bottom-2 right-2 w-24 overflow-hidden rounded-md border border-white/25 shadow-lg">
                <img src={lastThumb} alt="Última captura" className="block w-full" />
                <div className="flex bg-black/70">
                  <button
                    type="button"
                    onClick={undoLast}
                    title="Eliminar esta captura y repetirla"
                    className="flex-1 py-0.5 text-[9px] text-red-300 transition hover:bg-red-500/20"
                  >
                    Rehacer
                  </button>
                </div>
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
              {RESOLUTIONS.map((r, i) => {
                const tooBig =
                  controls.maxWidth !== undefined && r.width > controls.maxWidth
                return (
                  <option key={r.label} value={i} disabled={tooBig}>
                    {r.label}
                    {tooBig ? ' (no soportada)' : ''}
                  </option>
                )
              })}
            </select>
            {actualRes && (
              <span className="font-mono text-[10px] text-ink-faint" title="Resolución efectiva entregada por la cámara">
                → {actualRes}
              </span>
            )}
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
            onClick={() => setHistogram((v) => !v)}
            title="Histograma RGB y luminancia"
            className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] transition ${histogram ? 'bg-accent/20 text-accent-soft' : 'bg-panel-3 text-ink-dim hover:text-ink'}`}
            data-testid="toggle-histogram"
          >
            <Activity size={12} /> Hist
          </button>
          <button
            type="button"
            onClick={() => setZebras((v) => !v)}
            title="Zebras: rayas sobre zonas sobreexpuestas (>95%)"
            className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] transition ${zebras ? 'bg-accent/20 text-accent-soft' : 'bg-panel-3 text-ink-dim hover:text-ink'}`}
            data-testid="toggle-zebras"
          >
            ▨ Zebra
          </button>
          <button
            type="button"
            onClick={() => setPeaking((v) => !v)}
            title="Focus peaking: bordes nítidos resaltados en rojo"
            className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] transition ${peaking ? 'bg-accent/20 text-accent-soft' : 'bg-panel-3 text-ink-dim hover:text-ink'}`}
            data-testid="toggle-peaking"
          >
            <Focus size={12} /> Peak
          </button>
          <button
            type="button"
            onClick={() =>
              setSafeArea((m) => SAFE_AREA_MODES[(SAFE_AREA_MODES.indexOf(m) + 1) % SAFE_AREA_MODES.length])
            }
            title="Áreas seguras de entrega: 16:9, 9:16, 1:1"
            className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] transition ${safeArea !== 'off' ? 'bg-accent/20 text-accent-soft' : 'bg-panel-3 text-ink-dim hover:text-ink'}`}
            data-testid="toggle-safearea"
          >
            <Crop size={12} /> {safeArea === 'off' ? 'Safe' : safeArea}
          </button>
          <button
            type="button"
            onClick={() => {
              const el = shellRef.current
              if (document.fullscreenElement) void document.exitFullscreen()
              else void el?.requestFullscreen().catch(() => undefined)
            }}
            title="Pantalla completa"
            className="flex items-center gap-1.5 rounded-lg bg-panel-3 px-2.5 py-1.5 text-[11px] text-ink-dim transition hover:text-ink"
          >
            <Maximize2 size={12} />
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
        {(onion > 0 ||
          controls.zoom ||
          controls.focusDistance ||
          controls.exposureCompensation ||
          controls.colorTemperature) && (
          <div className="mx-auto mt-2 flex max-w-4xl flex-wrap items-center justify-center gap-x-5 gap-y-1.5">
            {onion > 0 && (
              <>
                <label className="flex items-center gap-1.5 text-[10.5px] text-ink-dim">
                  Onion opacidad
                  <input
                    type="range"
                    min={0.1}
                    max={0.7}
                    step={0.05}
                    value={onionOpacity}
                    onChange={(e) => setOnionOpacity(Number(e.target.value))}
                    className="w-20"
                  />
                </label>
                <button
                  type="button"
                  onClick={() => setOnionTint((t) => (t === 'none' ? 'redgreen' : 'none'))}
                  className={`rounded-lg px-2 py-1 text-[10.5px] transition ${onionTint === 'redgreen' ? 'bg-accent/20 text-accent-soft' : 'bg-panel-3 text-ink-dim hover:text-ink'}`}
                  title="Tinte del onion: anterior en rojo, siguiente en verde"
                >
                  Tinte R/V
                </button>
              </>
            )}
            {(
              [
                ['zoom', 'Zoom', controls.zoom],
                ['focusDistance', 'Foco', controls.focusDistance],
                ['exposureCompensation', 'Exposición', controls.exposureCompensation],
                ['colorTemperature', 'Balance', controls.colorTemperature],
              ] as const
            ).map(([key, label, cap]) =>
              cap ? (
                <label key={key} className="flex items-center gap-1.5 text-[10.5px] text-ink-dim">
                  {label}
                  <input
                    type="range"
                    min={cap.min}
                    max={cap.max}
                    step={cap.step}
                    defaultValue={cap.value}
                    onChange={(e) => {
                      const track = streamRef.current?.getVideoTracks()[0]
                      if (track) void applyCameraSetting(track, key, Number(e.target.value))
                    }}
                    className="w-24"
                    data-testid={`cam-${key}`}
                  />
                </label>
              ) : null,
            )}
          </div>
        )}

        <p className="mt-1.5 text-center text-[10px] text-ink-faint">
          Espacio captura · los frames van tras el frame seleccionado de la tira (o al final) ·
          los controles de cámara mostrados son los que tu hardware declara soportar
        </p>
      </div>
    </div>
  )
}
