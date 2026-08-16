import { useCallback, useMemo, useRef, useState } from 'react'
import { Eye, EyeOff, Scissors, Trash2, Volume2, VolumeX, ZoomIn, ZoomOut } from 'lucide-react'
import { useStore, projectDuration, sourceLimitsFor } from '../state/store.ts'
import { transport, useTime } from '../state/transport.ts'
import { readDragPayload } from '../state/dragPayload.ts'
import { addPayload } from '../state/actions.ts'
import { TimelineClip } from './TimelineClip'
import { seekTo } from '../player/useEngine.ts'
import { snapTime, tickStep } from '../core/time.ts'
import { resizeClipRight, trimClipLeft } from '../state/clipOps.ts'

const HEADER_WIDTH = 168
const RULER_HEIGHT = 28
const VIDEO_ROW = 50
const AUDIO_ROW = 42
const SNAP_PIXELS = 7

function rowHeight(kind: 'video' | 'audio') {
  return kind === 'video' ? VIDEO_ROW : AUDIO_ROW
}

function Ruler({ width, pps, duration }: { width: number; pps: number; duration: number }) {
  const step = tickStep(pps)
  const ticks: number[] = []
  for (let t = 0; t <= duration + step; t += step) ticks.push(t)

  return (
    <div
      className="relative shrink-0 select-none border-b border-line bg-panel-2"
      style={{ width, height: RULER_HEIGHT }}
    >
      {ticks.map((t) => (
        <div key={t} className="absolute top-0 h-full" style={{ left: t * pps }}>
          <div className="absolute top-0 h-2.5 w-px bg-[#3a3a4d]" />
          <span className="absolute left-1 top-1.5 font-mono text-[10px] text-ink-faint">
            {t >= 60
              ? `${Math.floor(t / 60)}:${String(Math.round(t % 60)).padStart(2, '0')}`
              : `${Number.isInteger(t) ? t : t.toFixed(2)}s`}
          </span>
          {/* Half-step tick for finer reading. */}
          <div className="absolute top-0 h-1.5 w-px bg-[#2c2c3c]" style={{ left: (step * pps) / 2 }} />
        </div>
      ))}
    </div>
  )
}

export function Timeline() {
  const project = useStore((s) => s.project)
  const assets = project.assets
  const pps = useStore((s) => s.pixelsPerSecond)
  const setPps = useStore((s) => s.setPixelsPerSecond)
  const selectedClipId = useStore((s) => s.selectedClipId)
  const selectClip = useStore((s) => s.selectClip)
  const updateClip = useStore((s) => s.updateClip)
  const removeClip = useStore((s) => s.removeClip)
  const splitClipAt = useStore((s) => s.splitClipAt)
  const pushHistory = useStore((s) => s.pushHistory)
  const time = useTime()

  const scrollRef = useRef<HTMLDivElement>(null)
  const rowsRef = useRef<HTMLDivElement>(null)
  const [dropTarget, setDropTarget] = useState<string | null>(null)

  const duration = projectDuration(project)
  const contentWidth = Math.max(900, (duration + 4) * pps)

  const dragRef = useRef<{
    mode: 'move' | 'trim-left' | 'trim-right'
    clipId: string
    pointerX: number
    /** Snapshot of the clip when the drag began — trims recompute from it. */
    origin: (typeof project.clips)[number]
    kind: 'video' | 'audio'
    moved: boolean
  } | null>(null)

  /** Snap a candidate start time to nearby clip edges and the playhead. */
  const snap = useCallback(
    (candidate: number, clipId: string, clipDuration: number) => {
      const targets: number[] = [0, transport.getTime()]
      for (const c of project.clips) {
        if (c.id === clipId) continue
        targets.push(c.start, c.start + c.duration)
      }
      return snapTime(candidate, clipDuration, targets, SNAP_PIXELS / pps)
    },
    [project.clips, pps],
  )

  const beginDrag = (
    event: React.PointerEvent,
    clipId: string,
    mode: 'move' | 'trim-left' | 'trim-right',
  ) => {
    const clip = project.clips.find((c) => c.id === clipId)
    if (!clip) return
    const track = project.tracks.find((t) => t.id === clip.trackId)
    if (track?.locked) return

    selectClip(clipId)
    event.stopPropagation()
    ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
    dragRef.current = {
      mode,
      clipId,
      pointerX: event.clientX,
      origin: { ...clip },
      kind: track?.kind ?? 'video',
      moved: false,
    }
  }

  const onClipPointerDown = (event: React.PointerEvent, clipId: string) =>
    beginDrag(event, clipId, 'move')

  const onTrimPointerDown = (event: React.PointerEvent, clipId: string, edge: 'left' | 'right') =>
    beginDrag(event, clipId, edge === 'left' ? 'trim-left' : 'trim-right')

  const onClipPointerMove = (event: React.PointerEvent) => {
    const drag = dragRef.current
    if (!drag) return
    const clip = project.clips.find((c) => c.id === drag.clipId)
    if (!clip) return

    const dx = event.clientX - drag.pointerX
    if (!drag.moved) {
      if (Math.abs(dx) < 3) return
      // Only record history once the drag is real, not on a plain click.
      pushHistory()
      drag.moved = true
    }

    if (drag.mode === 'trim-left') {
      // Recompute from the drag-start snapshot so source offsets accumulate once.
      const delta = snap(drag.origin.start + dx / pps, clip.id, 0) - drag.origin.start
      updateClip(clip.id, trimClipLeft(drag.origin, delta, sourceLimitsFor(project, clip)))
      return
    }

    if (drag.mode === 'trim-right') {
      const rawEnd = drag.origin.start + drag.origin.duration + dx / pps
      const end = snap(rawEnd, clip.id, 0)
      updateClip(
        clip.id,
        resizeClipRight(drag.origin, end - drag.origin.start, sourceLimitsFor(project, clip)),
      )
      return
    }

    const rawStart = drag.origin.start + dx / pps
    const start = snap(rawStart, clip.id, clip.duration)

    // Retarget the track under the cursor, but only among compatible tracks.
    let trackId = clip.trackId
    const rows = rowsRef.current
    if (rows) {
      const rect = rows.getBoundingClientRect()
      let offset = event.clientY - rect.top
      for (const track of project.tracks) {
        const h = rowHeight(track.kind)
        if (offset >= 0 && offset < h) {
          if (track.kind === drag.kind && !track.locked) trackId = track.id
          break
        }
        offset -= h
      }
    }

    updateClip(clip.id, { start, trackId })
  }

  const endClipDrag = (event: React.PointerEvent) => {
    if (dragRef.current) {
      try {
        ;(event.currentTarget as HTMLElement).releasePointerCapture(event.pointerId)
      } catch {
        /* pointer already released */
      }
    }
    dragRef.current = null
  }

  const timeFromEvent = (event: React.DragEvent | React.PointerEvent, element: HTMLElement) => {
    const rect = element.getBoundingClientRect()
    return Math.max(0, (event.clientX - rect.left) / pps)
  }

  const scrubFromRuler = (event: React.PointerEvent<HTMLDivElement>) => {
    seekTo(timeFromEvent(event, event.currentTarget))
  }

  const assetsById = useMemo(
    () => Object.fromEntries(assets.map((a) => [a.id, a])),
    [assets],
  )

  const selectedClip = project.clips.find((c) => c.id === selectedClipId)
  const canSplit =
    selectedClip &&
    time > selectedClip.start + 0.05 &&
    time < selectedClip.start + selectedClip.duration - 0.05

  return (
    <section className="flex h-full min-h-0 flex-col border-t border-line bg-panel">
      {/* Toolbar */}
      <header className="flex shrink-0 items-center gap-2 border-b border-line-soft px-3 py-1.5">
        <h2 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-faint">
          Línea de tiempo
        </h2>

        <div className="mx-2 h-4 w-px bg-line" />

        <button
          type="button"
          disabled={!canSplit}
          onClick={() => splitClipAt(time)}
          title="Dividir el clip seleccionado en el playhead"
          className="flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-ink-dim transition hover:bg-white/5 hover:text-ink disabled:cursor-not-allowed disabled:opacity-35"
        >
          <Scissors size={13} /> Dividir
        </button>
        <button
          type="button"
          disabled={!selectedClip}
          onClick={() => selectedClipId && removeClip(selectedClipId)}
          title="Eliminar el clip seleccionado (Supr)"
          className="flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-ink-dim transition hover:bg-red-500/10 hover:text-red-300 disabled:cursor-not-allowed disabled:opacity-35"
        >
          <Trash2 size={13} /> Eliminar
        </button>

        <div className="ml-auto flex items-center gap-1.5">
          <span className="mr-2 font-mono text-[11px] text-ink-faint">
            {project.clips.length} clips · {duration.toFixed(1)}s
          </span>
          <button
            type="button"
            onClick={() => setPps(pps / 1.35)}
            title="Alejar"
            className="rounded-md p-1.5 text-ink-dim transition hover:bg-white/5 hover:text-ink"
          >
            <ZoomOut size={14} />
          </button>
          <input
            type="range"
            min={14}
            max={420}
            step={1}
            value={pps}
            onChange={(e) => setPps(Number(e.target.value))}
            className="w-24"
            aria-label="Zoom de la línea de tiempo"
          />
          <button
            type="button"
            onClick={() => setPps(pps * 1.35)}
            title="Acercar"
            className="rounded-md p-1.5 text-ink-dim transition hover:bg-white/5 hover:text-ink"
          >
            <ZoomIn size={14} />
          </button>
        </div>
      </header>

      {/* Scrolls vertically if the viewport is too short for every track. */}
      <div className="flex min-h-0 flex-1 overflow-y-auto">
        {/* Track headers */}
        <div className="shrink-0 border-r border-line bg-panel-2" style={{ width: HEADER_WIDTH }}>
          <div className="border-b border-line" style={{ height: RULER_HEIGHT }} />
          {project.tracks.map((track) => (
            <div
              key={track.id}
              className="flex items-center gap-1.5 border-b border-line-soft px-2.5"
              style={{ height: rowHeight(track.kind) }}
            >
              <span
                className={[
                  'h-6 w-[3px] shrink-0 rounded-full',
                  track.kind === 'video' ? 'bg-indigo-500/80' : 'bg-emerald-500/80',
                ].join(' ')}
              />
              <span className="min-w-0 flex-1 truncate text-[10.5px] font-medium text-ink-dim">
                {track.name}
              </span>
              <button
                type="button"
                onClick={() =>
                  useStore.setState((s) => ({
                    project: {
                      ...s.project,
                      tracks: s.project.tracks.map((t) =>
                        t.id === track.id
                          ? { ...t, ...(t.kind === 'audio' ? { muted: !t.muted } : { hidden: !t.hidden }) }
                          : t,
                      ),
                    },
                  }))
                }
                title={track.kind === 'audio' ? 'Silenciar pista' : 'Ocultar pista'}
                className="rounded p-1 text-ink-faint transition hover:bg-white/5 hover:text-ink"
              >
                {track.kind === 'audio' ? (
                  track.muted ? <VolumeX size={12} /> : <Volume2 size={12} />
                ) : track.hidden ? (
                  <EyeOff size={12} />
                ) : (
                  <Eye size={12} />
                )}
              </button>
            </div>
          ))}
        </div>

        {/* Scrolling track area */}
        <div
          ref={scrollRef}
          className="relative min-w-0 flex-1 overflow-x-auto overflow-y-hidden"
          onWheel={(e) => {
            if (!e.ctrlKey && !e.metaKey) return
            e.preventDefault()
            setPps(pps * (e.deltaY < 0 ? 1.12 : 0.89))
          }}
        >
          <div className="relative" style={{ width: contentWidth }}>
            <div
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId)
                scrubFromRuler(e)
              }}
              onPointerMove={(e) => {
                if (e.buttons === 1) scrubFromRuler(e)
              }}
              className="cursor-ew-resize"
            >
              <Ruler width={contentWidth} pps={pps} duration={duration} />
            </div>

            <div ref={rowsRef} onPointerMove={onClipPointerMove} onPointerUp={endClipDrag}>
              {project.tracks.map((track) => (
                <div
                  key={track.id}
                  onDragOver={(e) => {
                    e.preventDefault()
                    e.dataTransfer.dropEffect = 'copy'
                    setDropTarget(track.id)
                  }}
                  onDragLeave={() => setDropTarget((t) => (t === track.id ? null : t))}
                  onDrop={(e) => {
                    e.preventDefault()
                    setDropTarget(null)
                    const payload = readDragPayload(e)
                    if (!payload) return
                    addPayload(payload, track.id, timeFromEvent(e, e.currentTarget))
                  }}
                  onPointerDown={() => selectClip(null)}
                  className={[
                    'relative border-b border-line-soft transition-colors',
                    dropTarget === track.id ? 'bg-accent/10' : 'bg-panel/40',
                    track.hidden ? 'opacity-45' : '',
                  ].join(' ')}
                  style={{
                    height: rowHeight(track.kind),
                    backgroundImage:
                      dropTarget === track.id
                        ? undefined
                        : 'repeating-linear-gradient(90deg, rgba(255,255,255,0.022) 0 1px, transparent 1px 100%)',
                    backgroundSize: `${tickStep(pps) * pps}px 100%`,
                  }}
                >
                  {project.clips
                    .filter((clip) => clip.trackId === track.id)
                    .map((clip) => (
                      <TimelineClip
                        key={clip.id}
                        clip={clip}
                        asset={clip.assetId ? assetsById[clip.assetId] : undefined}
                        left={clip.start * pps}
                        width={clip.duration * pps}
                        height={rowHeight(track.kind)}
                        selected={clip.id === selectedClipId}
                        onPointerDown={(e) => onClipPointerDown(e, clip.id)}
                        onTrimPointerDown={(e, edge) => onTrimPointerDown(e, clip.id, edge)}
                      />
                    ))}
                </div>
              ))}
            </div>

            {/* Playhead */}
            <div
              className="pointer-events-none absolute top-0 z-20 h-full w-px bg-accent-soft"
              style={{ left: time * pps }}
            >
              <div className="absolute -left-[5px] top-0 h-0 w-0 border-x-[5px] border-t-[7px] border-x-transparent border-t-accent-soft" />
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
