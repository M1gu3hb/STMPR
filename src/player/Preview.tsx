import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  SkipBack,
} from 'lucide-react'
import { useStore, projectDuration } from '../state/store.ts'
import { transport, useIsPlaying, useTime } from '../state/transport.ts'
import { formatTimecode } from '../ui/primitives'
import { handleCanvasPick, useEyedropperActive } from './eyedropper.ts'
import { seekTo, stepFrames, togglePlayback, usePlaybackEngine } from './useEngine.ts'
import { TransformOverlay } from './TransformOverlay'
import { MaskOverlay } from './MaskOverlay'

function TimeReadout() {
  const time = useTime()
  const project = useStore((s) => s.project)
  const duration = projectDuration(project)
  return (
    <div className="font-mono text-xs tabular-nums text-ink-dim">
      <span className="text-ink">{formatTimecode(time, project.fps)}</span>
      <span className="mx-1.5 text-ink-faint">/</span>
      <span>{formatTimecode(duration, project.fps)}</span>
    </div>
  )
}

/** Scrub bar under the viewer — a simplified duplicate of the timeline playhead. */
function Scrubber() {
  const time = useTime()
  const project = useStore((s) => s.project)
  const duration = projectDuration(project)
  const ref = useRef<HTMLDivElement>(null)
  const progress = Math.min(1, time / duration)

  const scrub = useCallback(
    (clientX: number) => {
      const el = ref.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      seekTo(((clientX - rect.left) / rect.width) * duration)
    },
    [duration],
  )

  return (
    <div
      ref={ref}
      className="group relative h-6 cursor-pointer select-none"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId)
        scrub(e.clientX)
      }}
      onPointerMove={(e) => {
        if (e.buttons === 1) scrub(e.clientX)
      }}
    >
      <div className="absolute top-1/2 h-1 w-full -translate-y-1/2 rounded-full bg-panel-3" />
      <div
        className="absolute top-1/2 h-1 -translate-y-1/2 rounded-full bg-gradient-to-r from-accent to-accent-2"
        style={{ width: `${progress * 100}%` }}
      />
      <div
        className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow ring-2 ring-accent transition-transform group-hover:scale-125"
        style={{ left: `${progress * 100}%` }}
      />
    </div>
  )
}

export function Preview() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const shellRef = useRef<HTMLDivElement>(null)
  const project = useStore((s) => s.project)
  const playing = useIsPlaying()
  const [fullscreen, setFullscreen] = useState(false)
  const pickingColor = useEyedropperActive()
  const maskToolActive = useStore((s) => s.maskTool !== 'off')

  usePlaybackEngine(canvasRef)

  useEffect(() => {
    const onChange = () => setFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])

  // Space plays, arrows step one frame — the two shortcuts every editor shares.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return
      if (target?.isContentEditable) return

      if (e.code === 'Space') {
        e.preventDefault()
        togglePlayback()
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault()
        stepFrames(e.shiftKey ? -project.fps : -1)
      } else if (e.code === 'ArrowRight') {
        e.preventDefault()
        stepFrames(e.shiftKey ? project.fps : 1)
      } else if (e.code === 'Home') {
        e.preventDefault()
        seekTo(0)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [project.fps])

  const toggleFullscreen = () => {
    if (document.fullscreenElement) {
      void document.exitFullscreen()
    } else {
      void shellRef.current?.requestFullscreen().catch(() => {})
    }
  }

  return (
    <div ref={shellRef} className="flex min-h-0 flex-1 flex-col bg-base">
      <div className="flex min-h-0 flex-1 items-center justify-center p-4">
        <div
          className="relative max-h-full w-full overflow-hidden rounded-xl border border-line-soft bg-black shadow-[0_18px_60px_-20px_rgba(0,0,0,0.9)]"
          style={{ aspectRatio: `${project.width} / ${project.height}`, maxWidth: '100%' }}
        >
          <canvas
            ref={canvasRef}
            width={project.width}
            height={project.height}
            onClick={(e) => {
              if (canvasRef.current) handleCanvasPick(canvasRef.current, e.clientX, e.clientY)
            }}
            className={`h-full w-full ${pickingColor ? 'cursor-crosshair' : ''}`}
          />
          {/* On-canvas transform handles for the selected visual clip. */}
          <TransformOverlay canvasRef={canvasRef} disabled={pickingColor || maskToolActive} />
          {/* Mask / GrabCut / tracking drawing layer. */}
          <MaskOverlay canvasRef={canvasRef} />
          {pickingColor && (
            <div className="pointer-events-none absolute inset-x-0 top-2 flex justify-center">
              <span className="rounded-md bg-black/70 px-2.5 py-1 text-[11px] text-white">
                Haz clic sobre el color a eliminar
              </span>
            </div>
          )}
        </div>
      </div>

      <div className="shrink-0 border-t border-line-soft bg-panel px-4 py-2.5">
        <Scrubber />
        <div className="mt-1 flex items-center justify-between gap-4">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => seekTo(0)}
              title="Ir al inicio (Inicio)"
              className="rounded-md p-2 text-ink-dim transition hover:bg-white/5 hover:text-ink"
            >
              <SkipBack size={16} />
            </button>
            <button
              type="button"
              onClick={() => stepFrames(-1)}
              title="Frame anterior (←)"
              className="rounded-md p-2 text-ink-dim transition hover:bg-white/5 hover:text-ink"
            >
              <ChevronLeft size={18} />
            </button>
            <button
              type="button"
              onClick={togglePlayback}
              title={playing ? 'Pausa (Espacio)' : 'Reproducir (Espacio)'}
              className="mx-1 flex h-10 w-10 items-center justify-center rounded-full bg-gradient-to-br from-accent to-accent-2 text-white shadow-[0_4px_18px_-4px_rgba(99,102,241,0.9)] transition hover:brightness-110"
            >
              {playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" className="ml-0.5" />}
            </button>
            <button
              type="button"
              onClick={() => stepFrames(1)}
              title="Frame siguiente (→)"
              className="rounded-md p-2 text-ink-dim transition hover:bg-white/5 hover:text-ink"
            >
              <ChevronRight size={18} />
            </button>
          </div>

          <TimeReadout />

          <div className="flex items-center gap-2">
            <span className="hidden font-mono text-[11px] text-ink-faint sm:inline">
              {project.width}×{project.height} · {project.fps} FPS
            </span>
            <button
              type="button"
              onClick={toggleFullscreen}
              title="Pantalla completa"
              className="rounded-md p-2 text-ink-dim transition hover:bg-white/5 hover:text-ink"
            >
              {fullscreen ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

/** Exposed so the timeline can jump the playhead without importing the engine. */
export { seekTo, transport }
