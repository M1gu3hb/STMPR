/**
 * Mix console: master meter (real analyser tap, with clip warning) and per-track
 * strips — gain, pan, mute, solo, role and voice-ducking. Everything writes into
 * the serialisable track model that both playback and the offline mixdown read.
 */

import { useEffect, useRef, useState } from 'react'
import { Headphones, Volume2, VolumeX } from 'lucide-react'
import { useStore } from '../state/store.ts'
import { masterPeak } from '../audio/engine.ts'
import { Slider } from '../ui/primitives'
import type { AudioRole, Track } from '../state/types.ts'

function MasterMeter() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [clipped, setClipped] = useState(false)
  const holdRef = useRef(0)

  useEffect(() => {
    let raf = 0
    const draw = () => {
      raf = requestAnimationFrame(draw)
      const canvas = canvasRef.current
      if (!canvas) return
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      const peak = masterPeak()
      if (peak > 0.99) holdRef.current = performance.now()
      setClipped(performance.now() - holdRef.current < 1200 && holdRef.current > 0)

      const w = canvas.width
      const h = canvas.height
      ctx.clearRect(0, 0, w, h)
      ctx.fillStyle = '#22223300'
      const filled = Math.min(1, peak) * w
      const grad = ctx.createLinearGradient(0, 0, w, 0)
      grad.addColorStop(0, '#34d399')
      grad.addColorStop(0.72, '#fbbf24')
      grad.addColorStop(0.92, '#f87171')
      ctx.fillStyle = grad
      ctx.fillRect(0, 0, filled, h)
    }
    raf = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(raf)
  }, [])

  return (
    <div className="flex items-center gap-2">
      <span className="text-[10.5px] text-ink-dim">Master</span>
      <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-panel-3">
        <canvas ref={canvasRef} width={200} height={10} className="h-full w-full" data-testid="master-meter" />
      </div>
      <span
        className={`font-mono text-[9px] ${clipped ? 'text-red-400' : 'text-ink-faint'}`}
        title="El limitador del bus master evita el clipping; este aviso marca picos a 0 dBFS"
      >
        {clipped ? 'CLIP' : 'OK'}
      </span>
    </div>
  )
}

function TrackStrip({ track }: { track: Track }) {
  const updateTrack = useStore((s) => s.updateTrack)
  const pushHistory = useStore((s) => s.pushHistory)

  return (
    <div className="rounded-lg border border-line-soft bg-panel-3/60 p-2">
      <div className="mb-1.5 flex items-center gap-1.5">
        <span className="min-w-0 flex-1 truncate text-[10.5px] font-medium text-ink-dim">
          {track.name}
        </span>
        <select
          value={track.audioRole ?? 'sfx'}
          onChange={(e) => {
            pushHistory()
            updateTrack(track.id, { audioRole: e.target.value as AudioRole })
          }}
          title="Rol de la pista: la voz agacha a las pistas de música con ducking activado"
          className="rounded border border-line bg-panel px-1 py-0.5 text-[9px] text-ink-dim outline-none"
        >
          <option value="music">música</option>
          <option value="sfx">efectos</option>
          <option value="voice">voz</option>
        </select>
        <button
          type="button"
          onClick={() => {
            pushHistory()
            updateTrack(track.id, { muted: !track.muted })
          }}
          title="Silenciar"
          className={`rounded p-1 transition ${track.muted ? 'text-red-300' : 'text-ink-faint hover:text-ink'}`}
        >
          {track.muted ? <VolumeX size={11} /> : <Volume2 size={11} />}
        </button>
        <button
          type="button"
          onClick={() => {
            pushHistory()
            updateTrack(track.id, { solo: !track.solo })
          }}
          title="Solo"
          className={`rounded p-1 transition ${track.solo ? 'text-amber-300' : 'text-ink-faint hover:text-ink'}`}
        >
          <Headphones size={11} />
        </button>
      </div>

      <Slider
        label="Ganancia"
        min={0}
        max={1.5}
        value={track.gain ?? 1}
        onCommit={pushHistory}
        onChange={(gain) => updateTrack(track.id, { gain })}
        format={(v) => `${Math.round(v * 100)}%`}
      />
      <Slider
        label="Pan"
        min={-1}
        max={1}
        step={0.05}
        value={track.pan ?? 0}
        onCommit={pushHistory}
        onChange={(pan) => updateTrack(track.id, { pan })}
        format={(v) => (v === 0 ? 'C' : v < 0 ? `${Math.round(-v * 100)}% I` : `${Math.round(v * 100)}% D`)}
      />

      {(track.audioRole ?? 'sfx') === 'music' && (
        <label className="mt-1.5 flex items-center gap-1.5 text-[10px] text-ink-dim">
          <input
            type="checkbox"
            checked={track.duckUnderVoice ?? false}
            onChange={(e) => {
              pushHistory()
              updateTrack(track.id, { duckUnderVoice: e.target.checked })
            }}
          />
          Agacharse bajo la voz (ducking)
        </label>
      )}
    </div>
  )
}

export function MixerPanel() {
  const tracks = useStore((s) => s.project.tracks)
  const audioTracks = tracks.filter((t) => t.kind === 'audio')

  return (
    <div className="mx-4 flex flex-col gap-2.5 rounded-xl border border-line-soft bg-panel-2 p-3">
      <MasterMeter />
      {audioTracks.map((track) => (
        <TrackStrip key={track.id} track={track} />
      ))}
      <p className="text-[10.5px] leading-relaxed text-ink-faint">
        Ganancia, pan y ducking se aplican con la misma aritmética en la reproducción
        y en la mezcla exportada. El limitador del master protege contra el clipping.
      </p>
    </div>
  )
}
