/**
 * Voice-over recorder.
 *
 * Records the microphone with MediaRecorder, decodes the take into an AudioBuffer,
 * persists the original blob atomically (the take is not "recorded" until it is on
 * disk) and drops a clip on the voice track at the playhead. The level meter and
 * device selector run off the real stream; monitoring routes mic → output and is
 * OFF by default (feedback protection).
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { Circle, Mic, Square, Trash2 } from 'lucide-react'
import { useStore } from '../state/store.ts'
import { transport } from '../state/transport.ts'
import { assetRegistry, blobStore, computePeaks } from '../media/assetRegistry.ts'
import { getAudioContext, resumeAudio } from '../audio/engine.ts'
import { persistBlob } from '../persistence/projectRepository.ts'
import { uid } from '../state/store.ts'
import { Segmented, Toggle } from '../ui/primitives'
import type { MediaAsset } from '../state/types.ts'

type RecState = 'idle' | 'arming' | 'countdown' | 'recording' | 'saving'

/** Leading/trailing span of `buffer` above the silence floor (-45 dBFS). */
function detectSilence(buffer: AudioBuffer): { startSec: number; endSec: number } {
  const data = buffer.getChannelData(0)
  const threshold = Math.pow(10, -45 / 20)
  const window = Math.floor(buffer.sampleRate * 0.02)
  let start = 0
  let end = data.length

  outer: for (let i = 0; i < data.length; i += window) {
    for (let j = i; j < Math.min(i + window, data.length); j++) {
      if (Math.abs(data[j]) > threshold) {
        start = i
        break outer
      }
    }
  }
  outer2: for (let i = data.length; i > 0; i -= window) {
    for (let j = Math.max(0, i - window); j < i; j++) {
      if (Math.abs(data[j]) > threshold) {
        end = i
        break outer2
      }
    }
  }
  return { startSec: start / buffer.sampleRate, endSec: end / buffer.sampleRate }
}

export function VoiceRecorder() {
  const project = useStore((s) => s.project)
  const addAssets = useStore((s) => s.addAssets)
  const addClip = useStore((s) => s.addClip)
  const addTrack = useStore((s) => s.addTrack)
  const showToast = useStore((s) => s.showToast)

  const [devices, setDevices] = useState<{ id: string; label: string }[]>([])
  const [deviceId, setDeviceId] = useState<string>('')
  const [state, setState] = useState<RecState>('idle')
  const [level, setLevel] = useState(0)
  const [countdownLeft, setCountdownLeft] = useState(0)
  const [countdownSec, setCountdownSec] = useState(3)
  const [monitor, setMonitor] = useState(false)
  const [trimSilence, setTrimSilence] = useState(true)
  const [elapsed, setElapsed] = useState(0)

  const streamRef = useRef<MediaStream | null>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  /** Late-bound so the recorder's onstop always sees the freshest handler. */
  const finishTakeRef = useRef<(blob: Blob) => Promise<void>>(async () => {})
  const monitorNodeRef = useRef<{ src: MediaStreamAudioSourceNode; gain: GainNode } | null>(null)
  const meterRafRef = useRef(0)
  const startedAtRef = useRef(0)

  const stopStream = useCallback(() => {
    cancelAnimationFrame(meterRafRef.current)
    if (monitorNodeRef.current) {
      monitorNodeRef.current.src.disconnect()
      monitorNodeRef.current.gain.disconnect()
      monitorNodeRef.current = null
    }
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
    setLevel(0)
  }, [])

  useEffect(() => () => stopStream(), [stopStream])

  /** Opens the mic (arming), wires the meter and optional monitor. */
  const arm = useCallback(async () => {
    setState('arming')
    try {
      await resumeAudio()
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: deviceId ? { deviceId: { exact: deviceId } } : true,
      })
      streamRef.current = stream

      // Devices only expose labels after permission is granted.
      const all = await navigator.mediaDevices.enumerateDevices()
      setDevices(
        all
          .filter((d) => d.kind === 'audioinput')
          .map((d, i) => ({ id: d.deviceId, label: d.label || `Micrófono ${i + 1}` })),
      )

      const ctx = getAudioContext()
      const src = ctx.createMediaStreamSource(stream)
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 1024
      src.connect(analyser)

      if (monitor) {
        const gain = ctx.createGain()
        gain.gain.value = 0.9
        src.connect(gain)
        gain.connect(ctx.destination)
        monitorNodeRef.current = { src, gain }
      }

      const data = new Float32Array(analyser.fftSize)
      const tick = () => {
        analyser.getFloatTimeDomainData(data)
        let peak = 0
        for (let i = 0; i < data.length; i++) peak = Math.max(peak, Math.abs(data[i]))
        setLevel(peak)
        if (state === 'recording') setElapsed((performance.now() - startedAtRef.current) / 1000)
        meterRafRef.current = requestAnimationFrame(tick)
      }
      meterRafRef.current = requestAnimationFrame(tick)
      return stream
    } catch {
      showToast('No se pudo abrir el micrófono. Revisa permisos y dispositivo.')
      setState('idle')
      return null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- state is read via closure refresh below
  }, [deviceId, monitor, showToast])

  const beginRecording = useCallback((stream: MediaStream) => {
    const mime = ['audio/webm;codecs=opus', 'audio/webm'].find((m) =>
      MediaRecorder.isTypeSupported(m),
    )
    if (!mime) {
      showToast('Este navegador no puede grabar audio (MediaRecorder sin soporte).')
      setState('idle')
      stopStream()
      return
    }
    const recorder = new MediaRecorder(stream, { mimeType: mime })
    const chunks: Blob[] = []
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data)
    }
    recorder.onstop = () => {
      void finishTakeRef.current(new Blob(chunks, { type: mime }))
    }
    recorderRef.current = recorder
    startedAtRef.current = performance.now()
    setElapsed(0)
    recorder.start(200)
    setState('recording')
    // eslint-disable-next-line react-hooks/exhaustive-deps -- stopStream/showToast stable
  }, [])

  const start = async () => {
    const stream = await arm()
    if (!stream) return
    if (countdownSec > 0) {
      setState('countdown')
      setCountdownLeft(countdownSec)
      let left = countdownSec
      const step = () => {
        left -= 1
        if (left <= 0) {
          beginRecording(stream)
        } else {
          setCountdownLeft(left)
          setTimeout(step, 1000)
        }
      }
      setTimeout(step, 1000)
    } else {
      beginRecording(stream)
    }
  }

  const stop = () => {
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      setState('saving')
      recorderRef.current.stop()
    }
  }

  const cancel = () => {
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.onstop = null
      recorderRef.current.stop()
    }
    recorderRef.current = null
    stopStream()
    setState('idle')
  }

  /** The voice track, created with its role if the project has none yet. */
  const voiceTrackId = (): string => {
    const existing = project.tracks.find((t) => t.kind === 'audio' && t.audioRole === 'voice')
    if (existing) return existing.id
    return addTrack('audio', 'VOZ', { audioRole: 'voice' })
  }

  const finishTake = async (blob: Blob) => {
    stopStream()
    recorderRef.current = null
    try {
      const ctx = getAudioContext()
      const buffer = await ctx.decodeAudioData(await blob.arrayBuffer())
      if (buffer.duration < 0.2) {
        showToast('La toma es demasiado corta.')
        setState('idle')
        return
      }

      const assetId = uid('asset')
      const blobId = uid('blob')
      blobStore.put(blobId, blob)
      // A take is not "recorded" until the bytes are on disk.
      const persisted = await persistBlob(blobId, blob)
      assetRegistry.setAudio(assetId, buffer, computePeaks(buffer))

      const takeNumber =
        project.assets.filter((a) => a.name.startsWith('Voz ')).length + 1
      const asset: MediaAsset = {
        id: assetId,
        kind: 'audio',
        name: `Voz ${takeNumber}`,
        frameCount: 0,
        duration: buffer.duration,
        blobId,
      }
      addAssets([asset])

      const trackId = voiceTrackId()
      const clip = {
        id: uid('clip'),
        trackId,
        kind: 'audio' as const,
        name: asset.name,
        start: Math.max(0, transport.getTime()),
        duration: buffer.duration,
        assetId,
        sourceStartSec: 0,
        volume: 1,
        fadeIn: 0,
        fadeOut: 0,
        loop: false,
      }

      if (trimSilence) {
        const { startSec, endSec } = detectSilence(buffer)
        if (endSec - startSec > 0.2 && (startSec > 0.05 || endSec < buffer.duration - 0.05)) {
          // Non-destructive: the clip's source window skips the silence, the
          // original take stays intact in the asset.
          Object.assign(clip, {
            sourceStartSec: startSec,
            sourceSpanSec: endSec - startSec,
            duration: endSec - startSec,
            followAsset: false,
          })
        }
      }

      addClip(clip)
      showToast(
        persisted
          ? `Toma "${asset.name}" grabada (${clip.duration.toFixed(1)}s).`
          : `Toma grabada pero NO guardada en disco (¿sin espacio?). Reintenta desde la barra superior.`,
      )
    } catch {
      showToast('No se pudo decodificar la grabación.')
    } finally {
      setState('idle')
    }
  }

  // Bind after render (updating a ref during render is illegal in React 19).
  useEffect(() => {
    finishTakeRef.current = finishTake
  })

  const busy = state === 'recording' || state === 'countdown' || state === 'saving'

  return (
    <div className="mx-4 flex flex-col gap-3 rounded-xl border border-line-soft bg-panel-2 p-3">
      <div className="flex items-center gap-2">
        <Mic size={13} className="text-ink-dim" />
        <span className="text-xs font-semibold text-ink">Grabar voz</span>
        {state === 'recording' && (
          <span className="ml-auto flex items-center gap-1.5 font-mono text-[11px] text-red-300">
            <Circle size={8} fill="currentColor" className="animate-pulse" /> {elapsed.toFixed(1)}s
          </span>
        )}
      </div>

      <label className="block">
        <span className="mb-1 block text-[10.5px] text-ink-dim">Micrófono</span>
        <select
          value={deviceId}
          onChange={(e) => setDeviceId(e.target.value)}
          disabled={busy}
          className="w-full rounded-lg border border-line bg-panel-3 px-2 py-1.5 text-[11px] text-ink outline-none"
          data-testid="voice-device"
        >
          <option value="">Predeterminado</option>
          {devices.map((d) => (
            <option key={d.id} value={d.id}>
              {d.label}
            </option>
          ))}
        </select>
      </label>

      {/* Level meter — real analyser peaks from the live stream. */}
      <div className="h-2 overflow-hidden rounded-full bg-panel-3" data-testid="voice-meter">
        <div
          className={`h-full transition-[width] duration-75 ${level > 0.92 ? 'bg-red-400' : 'bg-emerald-400'}`}
          style={{ width: `${Math.min(100, level * 130)}%` }}
        />
      </div>

      <div className="flex items-center gap-2">
        <span className="text-[10.5px] text-ink-dim">Cuenta atrás</span>
        <Segmented
          size="sm"
          value={countdownSec}
          onChange={setCountdownSec}
          options={[
            { value: 0, label: '0' },
            { value: 3, label: '3s' },
            { value: 5, label: '5s' },
          ]}
        />
      </div>

      <Toggle
        checked={monitor}
        onChange={setMonitor}
        label={monitor ? 'Monitor activado (auriculares)' : 'Monitor desactivado'}
      />
      <Toggle
        checked={trimSilence}
        onChange={setTrimSilence}
        label="Recortar silencios al inicio y final"
      />

      {state === 'countdown' ? (
        <div className="flex items-center justify-center rounded-lg bg-panel-3 py-3 font-mono text-2xl text-accent-soft">
          {countdownLeft}
        </div>
      ) : state === 'recording' ? (
        <div className="flex gap-2">
          <button
            type="button"
            onClick={stop}
            data-testid="voice-stop"
            className="flex flex-1 items-center justify-center gap-2 rounded-lg bg-red-500/90 px-3 py-2 text-xs font-semibold text-white transition hover:bg-red-500"
          >
            <Square size={12} fill="currentColor" /> Detener y añadir
          </button>
          <button
            type="button"
            onClick={cancel}
            title="Cancelar sin guardar"
            className="rounded-lg border border-line px-3 py-2 text-xs text-ink-dim transition hover:text-red-300"
          >
            <Trash2 size={13} />
          </button>
        </div>
      ) : (
        <button
          type="button"
          disabled={state !== 'idle'}
          onClick={() => void start()}
          data-testid="voice-record"
          className="flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-red-500 to-red-600 px-3 py-2.5 text-xs font-semibold text-white transition hover:brightness-110 disabled:opacity-50"
        >
          <Circle size={11} fill="currentColor" />
          {state === 'saving' ? 'Guardando…' : state === 'arming' ? 'Abriendo micrófono…' : 'Grabar'}
        </button>
      )}

      <p className="text-[10.5px] leading-relaxed text-ink-faint">
        La toma se añade como asset y como clip en la pista VOZ en el playhead. Los
        efectos de voz (robot, radio, monstruo…) se aplican desde el inspector del clip.
      </p>
    </div>
  )
}
