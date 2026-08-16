/**
 * Multi-track timeline.
 *
 * Tracks are dynamic, serialisable data: create, rename, reorder, resize, hide,
 * mute, solo, lock and delete all edit `project.tracks` through the store (and are
 * therefore undoable). Clip interaction supports multi-selection, snapping to a
 * configurable target set, edge auto-scroll while dragging and zoom around the
 * cursor. The ruler carries markers and the in/out work area.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Flag,
  Headphones,
  Lock,
  LockOpen,
  Magnet,
  Maximize,
  MoreVertical,
  Plus,
  Repeat,
  Scissors,
  Trash2,
  Volume2,
  VolumeX,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { useStore, projectDuration, sourceLimitsFor } from '../state/store.ts'
import type { Track } from '../state/types.ts'
import { transport, useTime } from '../state/transport.ts'
import { readDragPayload } from '../state/dragPayload.ts'
import { addPayload, closeGapAt } from '../state/actions.ts'
import { TimelineClip } from './TimelineClip'
import { seekTo } from '../player/useEngine.ts'
import { formatTimecode } from '../ui/primitives'
import { snapTime, tickStep } from '../core/time.ts'
import { resizeClipRight, trimClipLeft } from '../state/clipOps.ts'

const HEADER_WIDTH = 190
const RULER_HEIGHT = 30
const VIDEO_ROW = 50
const AUDIO_ROW = 42
const SNAP_PIXELS = 7

function rowHeight(track: Track) {
  return track.height ?? (track.kind === 'video' ? VIDEO_ROW : AUDIO_ROW)
}

// ------------------------------------------------------------------ ruler

function Ruler({
  width,
  pps,
  duration,
}: {
  width: number
  pps: number
  duration: number
}) {
  const project = useStore((s) => s.project)
  const removeMarker = useStore((s) => s.removeMarker)
  const step = tickStep(pps)
  const ticks: number[] = []
  for (let t = 0; t <= duration + step; t += step) ticks.push(t)

  const inPoint = project.inPoint
  const outPoint = project.outPoint

  return (
    <div
      className="relative shrink-0 select-none border-b border-line bg-panel-2"
      style={{ width, height: RULER_HEIGHT }}
    >
      {/* Work area shading */}
      {inPoint !== undefined && outPoint !== undefined && (
        <div
          className="absolute top-0 h-full bg-accent/15"
          data-testid="work-area"
          style={{ left: inPoint * pps, width: Math.max(1, (outPoint - inPoint) * pps) }}
        />
      )}
      {inPoint !== undefined && (
        <div className="absolute top-0 h-full w-[2px] bg-emerald-400/90" style={{ left: inPoint * pps }} />
      )}
      {outPoint !== undefined && (
        <div className="absolute top-0 h-full w-[2px] bg-red-400/90" style={{ left: outPoint * pps }} />
      )}

      {ticks.map((t) => (
        <div key={t} className="absolute top-0 h-full" style={{ left: t * pps }}>
          <div className="absolute top-0 h-2.5 w-px bg-[#3a3a4d]" />
          <span className="absolute left-1 top-1.5 font-mono text-[10px] text-ink-faint">
            {t >= 60
              ? `${Math.floor(t / 60)}:${String(Math.round(t % 60)).padStart(2, '0')}`
              : `${Number.isInteger(t) ? t : t.toFixed(2)}s`}
          </span>
          <div className="absolute top-0 h-1.5 w-px bg-[#2c2c3c]" style={{ left: (step * pps) / 2 }} />
        </div>
      ))}

      {/* Markers — click seeks, double-click removes. */}
      {(project.markers ?? []).map((marker) => (
        <button
          key={marker.id}
          type="button"
          title={`${marker.name ?? 'Marcador'} · ${marker.time.toFixed(2)}s — doble clic para eliminar`}
          onClick={(e) => {
            e.stopPropagation()
            seekTo(marker.time)
          }}
          onDoubleClick={(e) => {
            e.stopPropagation()
            removeMarker(marker.id)
          }}
          className="absolute bottom-0 z-10 -translate-x-1/2"
          style={{ left: marker.time * pps }}
          data-testid="timeline-marker"
        >
          <Flag size={11} fill={marker.color ?? '#fbbf24'} className="text-amber-300" />
        </button>
      ))}
    </div>
  )
}

// ------------------------------------------------------------------ track header

function TrackHeader({ track }: { track: Track }) {
  const updateTrack = useStore((s) => s.updateTrack)
  const moveTrack = useStore((s) => s.moveTrack)
  const removeTrack = useStore((s) => s.removeTrack)
  const pushHistory = useStore((s) => s.pushHistory)
  const project = useStore((s) => s.project)
  const [menuOpen, setMenuOpen] = useState(false)

  const clipCount = project.clips.filter((c) => c.trackId === track.id).length
  const peers = project.tracks.filter((t) => t.kind === track.kind)

  const rename = () => {
    const name = window.prompt('Nombre de la pista:', track.name)
    if (!name?.trim()) return
    pushHistory()
    updateTrack(track.id, { name: name.trim() })
  }

  const remove = () => {
    if (peers.length <= 1) return
    if (
      clipCount > 0 &&
      !window.confirm(`La pista "${track.name}" contiene ${clipCount} clip(s). ¿Eliminarla junto a sus clips?`)
    ) {
      return
    }
    removeTrack(track.id)
  }

  return (
    <div
      className="group/track relative flex items-center gap-1 border-b border-line-soft px-2"
      style={{ height: rowHeight(track) }}
      data-testid={`track-header-${track.id}`}
    >
      <span
        className={[
          'h-6 w-[3px] shrink-0 rounded-full',
          track.kind === 'video' ? 'bg-indigo-500/80' : 'bg-emerald-500/80',
        ].join(' ')}
      />
      <button
        type="button"
        onDoubleClick={rename}
        title={`${track.name} — doble clic para renombrar`}
        className="min-w-0 flex-1 truncate text-left text-[10.5px] font-medium text-ink-dim"
      >
        {track.name}
      </button>

      <button
        type="button"
        onClick={() => {
          pushHistory()
          updateTrack(
            track.id,
            track.kind === 'audio' ? { muted: !track.muted } : { hidden: !track.hidden },
          )
        }}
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

      <button
        type="button"
        onClick={() => {
          pushHistory()
          updateTrack(track.id, { solo: !track.solo })
        }}
        title="Solo: sólo las pistas en solo de este tipo se ven/oyen"
        className={[
          'rounded p-1 transition hover:bg-white/5',
          track.solo ? 'text-amber-300' : 'text-ink-faint hover:text-ink',
        ].join(' ')}
      >
        <Headphones size={12} />
      </button>

      <button
        type="button"
        onClick={() => {
          pushHistory()
          updateTrack(track.id, { locked: !track.locked })
        }}
        title={track.locked ? 'Desbloquear pista' : 'Bloquear pista (sin ediciones)'}
        className={[
          'rounded p-1 transition hover:bg-white/5',
          track.locked ? 'text-red-300' : 'text-ink-faint hover:text-ink',
        ].join(' ')}
      >
        {track.locked ? <Lock size={12} /> : <LockOpen size={12} />}
      </button>

      <button
        type="button"
        onClick={() => setMenuOpen((o) => !o)}
        title="Más opciones de pista"
        className="rounded p-1 text-ink-faint transition hover:bg-white/5 hover:text-ink"
      >
        <MoreVertical size={12} />
      </button>

      {menuOpen && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setMenuOpen(false)} />
          <div className="absolute right-1 top-full z-40 mt-1 flex w-44 flex-col rounded-lg border border-line bg-panel-3 py-1 shadow-xl">
            <MenuItem label="Renombrar" onClick={() => { setMenuOpen(false); rename() }} />
            <MenuItem
              label="Subir"
              icon={<ChevronUp size={11} />}
              onClick={() => { setMenuOpen(false); moveTrack(track.id, -1) }}
            />
            <MenuItem
              label="Bajar"
              icon={<ChevronDown size={11} />}
              onClick={() => { setMenuOpen(false); moveTrack(track.id, 1) }}
            />
            <MenuItem
              label="Más alta"
              onClick={() => {
                pushHistory()
                updateTrack(track.id, { height: Math.min(96, rowHeight(track) + 12) })
              }}
            />
            <MenuItem
              label="Más baja"
              onClick={() => {
                pushHistory()
                updateTrack(track.id, { height: Math.max(28, rowHeight(track) - 12) })
              }}
            />
            {track.kind === 'audio' && (
              <MenuItem
                label={track.duckUnderVoice ? 'No agachar bajo la voz' : 'Agachar bajo la voz'}
                onClick={() => {
                  pushHistory()
                  updateTrack(track.id, { duckUnderVoice: !track.duckUnderVoice })
                  setMenuOpen(false)
                }}
              />
            )}
            <MenuItem
              label="Eliminar pista"
              icon={<Trash2 size={11} />}
              danger
              disabled={peers.length <= 1}
              onClick={() => { setMenuOpen(false); remove() }}
            />
          </div>
        </>
      )}
    </div>
  )
}

function MenuItem({
  label,
  icon,
  onClick,
  danger,
  disabled,
}: {
  label: string
  icon?: React.ReactNode
  onClick: () => void
  danger?: boolean
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={[
        'flex items-center gap-2 px-3 py-1.5 text-left text-[11px] transition disabled:opacity-30',
        danger ? 'text-red-300 hover:bg-red-500/10' : 'text-ink-dim hover:bg-white/5 hover:text-ink',
      ].join(' ')}
    >
      {icon}
      {label}
    </button>
  )
}

// ------------------------------------------------------------------ timeline

export function Timeline() {
  const project = useStore((s) => s.project)
  const assets = project.assets
  const pps = useStore((s) => s.pixelsPerSecond)
  const setPps = useStore((s) => s.setPixelsPerSecond)
  const selectedClipIds = useStore((s) => s.selectedClipIds)
  const selectClip = useStore((s) => s.selectClip)
  const toggleClipSelection = useStore((s) => s.toggleClipSelection)
  const updateClip = useStore((s) => s.updateClip)
  const removeClips = useStore((s) => s.removeClips)
  const splitClipAt = useStore((s) => s.splitClipAt)
  const pushHistory = useStore((s) => s.pushHistory)
  const addTrack = useStore((s) => s.addTrack)
  const snapEnabled = useStore((s) => s.snapEnabled)
  const setSnapEnabled = useStore((s) => s.setSnapEnabled)
  const loopPlayback = useStore((s) => s.loopPlayback)
  const setLoopPlayback = useStore((s) => s.setLoopPlayback)
  const time = useTime()

  const scrollRef = useRef<HTMLDivElement>(null)
  const rowsRef = useRef<HTMLDivElement>(null)
  const [dropTarget, setDropTarget] = useState<string | null>(null)

  const duration = projectDuration(project)
  const contentWidth = Math.max(900, (duration + 4) * pps)

  const dragRef = useRef<{
    mode: 'move' | 'trim-left' | 'trim-right'
    clipId: string
    /** Content-relative grab X at drag start (immune to auto-scroll). */
    grabContentX: number
    origin: (typeof project.clips)[number]
    /** Other selected clips moving together, with their start offsets. */
    companions: { id: string; startOffset: number; origin: (typeof project.clips)[number] }[]
    kind: 'video' | 'audio'
    moved: boolean
  } | null>(null)

  /** X inside the scrolled content, from a mouse event. */
  const contentX = (clientX: number) => {
    const rows = rowsRef.current
    if (!rows) return 0
    return clientX - rows.getBoundingClientRect().left
  }

  /** Snap a candidate start time to clip edges, playhead, markers and in/out. */
  const snap = useCallback(
    (candidate: number, clipId: string, clipDuration: number) => {
      if (!snapEnabled) return Math.max(0, candidate)
      const targets: number[] = [0, transport.getTime()]
      for (const c of project.clips) {
        if (c.id === clipId) continue
        targets.push(c.start, c.start + c.duration)
      }
      for (const m of project.markers ?? []) targets.push(m.time)
      if (project.inPoint !== undefined) targets.push(project.inPoint)
      if (project.outPoint !== undefined) targets.push(project.outPoint)
      // Frame grid: nearest frame boundary counts as a target too.
      targets.push(Math.round(candidate * project.fps) / project.fps)
      return snapTime(candidate, clipDuration, targets, SNAP_PIXELS / pps)
    },
    [project.clips, project.markers, project.inPoint, project.outPoint, project.fps, pps, snapEnabled],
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

    // Ctrl/Cmd toggles membership without starting a drag.
    if (event.ctrlKey || event.metaKey) {
      toggleClipSelection(clipId)
      event.stopPropagation()
      return
    }

    const alreadySelected = selectedClipIds.includes(clipId)
    if (!alreadySelected) selectClip(clipId)

    const companions =
      mode === 'move'
        ? project.clips
            .filter(
              (c) =>
                c.id !== clipId &&
                (alreadySelected ? selectedClipIds.includes(c.id) : false) &&
                !project.tracks.find((t) => t.id === c.trackId)?.locked,
            )
            .map((c) => ({ id: c.id, startOffset: c.start - clip.start, origin: { ...c } }))
        : []

    event.stopPropagation()
    ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
    dragRef.current = {
      mode,
      clipId,
      grabContentX: contentX(event.clientX) - clip.start * pps,
      origin: { ...clip },
      companions,
      kind: track?.kind ?? 'video',
      moved: false,
    }
  }

  const onClipPointerDown = (event: React.PointerEvent, clipId: string) =>
    beginDrag(event, clipId, 'move')

  const onTrimPointerDown = (event: React.PointerEvent, clipId: string, edge: 'left' | 'right') =>
    beginDrag(event, clipId, edge === 'left' ? 'trim-left' : 'trim-right')

  /** Scrolls when the pointer approaches the container's horizontal edges. */
  const autoScroll = (clientX: number) => {
    const el = scrollRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const margin = 42
    if (clientX > rect.right - margin) el.scrollLeft += 14
    else if (clientX < rect.left + margin + HEADER_WIDTH * 0) el.scrollLeft -= 14
  }

  const onClipPointerMove = (event: React.PointerEvent) => {
    const drag = dragRef.current
    if (!drag) return
    const clip = project.clips.find((c) => c.id === drag.clipId)
    if (!clip) return

    const pointerContentX = contentX(event.clientX)
    if (!drag.moved) {
      if (Math.abs(pointerContentX - (drag.grabContentX + drag.origin.start * pps)) < 3) return
      // Only record history once the drag is real, not on a plain click.
      pushHistory()
      drag.moved = true
    }

    autoScroll(event.clientX)

    if (drag.mode === 'trim-left') {
      const raw = pointerContentX / pps
      const delta = snap(raw, clip.id, 0) - drag.origin.start
      updateClip(clip.id, trimClipLeft(drag.origin, delta, sourceLimitsFor(project, clip)))
      return
    }

    if (drag.mode === 'trim-right') {
      const rawEnd = pointerContentX / pps
      const end = snap(rawEnd, clip.id, 0)
      updateClip(
        clip.id,
        resizeClipRight(drag.origin, end - drag.origin.start, sourceLimitsFor(project, clip)),
      )
      return
    }

    const rawStart = (pointerContentX - drag.grabContentX) / pps
    const start = snap(rawStart, clip.id, clip.duration)

    // Retarget the track under the cursor, but only among compatible tracks.
    let trackId = clip.trackId
    const rows = rowsRef.current
    if (rows) {
      const rect = rows.getBoundingClientRect()
      let offset = event.clientY - rect.top
      for (const track of project.tracks) {
        const h = rowHeight(track)
        if (offset >= 0 && offset < h) {
          if (track.kind === drag.kind && !track.locked) trackId = track.id
          break
        }
        offset -= h
      }
    }

    updateClip(clip.id, { start, trackId })
    // The rest of the selection moves rigidly with the dragged clip.
    for (const companion of drag.companions) {
      updateClip(companion.id, { start: Math.max(0, start + companion.startOffset) })
    }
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

  // Fit-to-view: sized so the whole film plus margin fills the visible width.
  const fitTimeline = useCallback(() => {
    const el = scrollRef.current
    if (!el || duration <= 0) return
    setPps(Math.max(14, Math.min(420, (el.clientWidth - 60) / (duration + 0.5))))
    el.scrollLeft = 0
  }, [duration, setPps])

  useEffect(() => {
    const handler = () => fitTimeline()
    window.addEventListener('stmpr:fit-timeline', handler)
    return () => window.removeEventListener('stmpr:fit-timeline', handler)
  }, [fitTimeline])

  /** Ctrl+wheel zooms around the cursor: the time under it stays put. */
  const onWheel = (e: React.WheelEvent) => {
    if (!e.ctrlKey && !e.metaKey) return
    e.preventDefault()
    const el = scrollRef.current
    if (!el) return
    const cursorX = e.clientX - el.getBoundingClientRect().left
    const cursorTime = (el.scrollLeft + cursorX) / pps
    const next = Math.max(14, Math.min(420, pps * (e.deltaY < 0 ? 1.12 : 0.89)))
    setPps(next)
    requestAnimationFrame(() => {
      el.scrollLeft = Math.max(0, cursorTime * next - cursorX)
    })
  }

  const assetsById = useMemo(() => Object.fromEntries(assets.map((a) => [a.id, a])), [assets])

  const selectedClipId = useStore((s) => s.selectedClipId)
  const selectedClip = project.clips.find((c) => c.id === selectedClipId)
  const canSplit =
    selectedClip &&
    time > selectedClip.start + 0.05 &&
    time < selectedClip.start + selectedClip.duration - 0.05

  const frameNumber = Math.round(time * project.fps)

  return (
    <section className="flex h-full min-h-0 flex-col border-t border-line bg-panel">
      {/* Toolbar */}
      <header className="flex shrink-0 items-center gap-1.5 border-b border-line-soft px-3 py-1.5">
        <h2 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-faint">
          Línea de tiempo
        </h2>

        <div className="mx-1.5 h-4 w-px bg-line" />

        <button
          type="button"
          disabled={!canSplit}
          onClick={() => splitClipAt(time)}
          title="Dividir el clip seleccionado en el playhead (S)"
          className="flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-ink-dim transition hover:bg-white/5 hover:text-ink disabled:cursor-not-allowed disabled:opacity-35"
        >
          <Scissors size={13} /> Dividir
        </button>
        <button
          type="button"
          disabled={selectedClipIds.length === 0}
          onClick={() => removeClips(selectedClipIds)}
          title="Eliminar la selección (Supr) · Shift+Supr cierra el hueco"
          className="flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-ink-dim transition hover:bg-red-500/10 hover:text-red-300 disabled:cursor-not-allowed disabled:opacity-35"
        >
          <Trash2 size={13} /> Eliminar
        </button>
        <button
          type="button"
          onClick={() => {
            const trackId = selectedClip?.trackId ?? project.tracks.find((t) => t.kind === 'video')?.id
            if (trackId && !closeGapAt(trackId, time)) {
              useStore.getState().showToast('No hay hueco bajo el playhead en esa pista.')
            }
          }}
          title="Cerrar el hueco bajo el playhead en la pista seleccionada"
          className="rounded-md px-2 py-1 text-xs text-ink-dim transition hover:bg-white/5 hover:text-ink"
        >
          Cerrar hueco
        </button>

        <div className="mx-1.5 h-4 w-px bg-line" />

        <button
          type="button"
          onClick={() => setSnapEnabled(!snapEnabled)}
          title="Imán: frames, playhead, marcadores, bordes de clips e in/out"
          className={[
            'rounded-md p-1.5 transition hover:bg-white/5',
            snapEnabled ? 'text-accent-soft' : 'text-ink-faint hover:text-ink',
          ].join(' ')}
          data-testid="snap-toggle"
        >
          <Magnet size={13} />
        </button>
        <button
          type="button"
          onClick={() => setLoopPlayback(!loopPlayback)}
          title="Loop de reproducción (L) — respeta el rango in/out"
          className={[
            'rounded-md p-1.5 transition hover:bg-white/5',
            loopPlayback ? 'text-accent-soft' : 'text-ink-faint hover:text-ink',
          ].join(' ')}
          data-testid="loop-toggle"
        >
          <Repeat size={13} />
        </button>
        <button
          type="button"
          onClick={fitTimeline}
          title="Ajustar el proyecto al ancho visible (F)"
          className="rounded-md p-1.5 text-ink-faint transition hover:bg-white/5 hover:text-ink"
        >
          <Maximize size={13} />
        </button>

        <div className="ml-auto flex items-center gap-1.5">
          <span className="mr-1 font-mono text-[10.5px] text-ink-faint" data-testid="frame-indicator">
            f{frameNumber} · {formatTimecode(time, project.fps)}
          </span>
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
          <div
            className="flex items-center justify-end gap-1 border-b border-line px-2"
            style={{ height: RULER_HEIGHT }}
          >
            <button
              type="button"
              onClick={() => addTrack('video')}
              title="Añadir pista de vídeo"
              className="flex items-center gap-0.5 rounded bg-indigo-500/15 px-1.5 py-0.5 text-[9.5px] font-semibold text-indigo-300 transition hover:bg-indigo-500/25"
              data-testid="add-video-track"
            >
              <Plus size={9} /> V
            </button>
            <button
              type="button"
              onClick={() => addTrack('audio')}
              title="Añadir pista de audio"
              className="flex items-center gap-0.5 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[9.5px] font-semibold text-emerald-300 transition hover:bg-emerald-500/25"
              data-testid="add-audio-track"
            >
              <Plus size={9} /> A
            </button>
          </div>
          {project.tracks.map((track) => (
            <TrackHeader key={track.id} track={track} />
          ))}
        </div>

        {/* Scrolling track area */}
        <div
          ref={scrollRef}
          className="relative min-w-0 flex-1 overflow-x-auto overflow-y-hidden"
          onWheel={onWheel}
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
                    if (track.locked) return
                    e.preventDefault()
                    e.dataTransfer.dropEffect = 'copy'
                    setDropTarget(track.id)
                  }}
                  onDragLeave={() => setDropTarget((t) => (t === track.id ? null : t))}
                  onDrop={(e) => {
                    e.preventDefault()
                    setDropTarget(null)
                    if (track.locked) return
                    const payload = readDragPayload(e)
                    if (!payload) return
                    addPayload(payload, track.id, timeFromEvent(e, e.currentTarget))
                  }}
                  onPointerDown={() => selectClip(null)}
                  className={[
                    'relative border-b border-line-soft transition-colors',
                    dropTarget === track.id ? 'bg-accent/10' : 'bg-panel/40',
                    track.hidden || track.muted ? 'opacity-45' : '',
                    track.locked ? 'opacity-60' : '',
                  ].join(' ')}
                  style={{
                    height: rowHeight(track),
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
                        height={rowHeight(track)}
                        selected={selectedClipIds.includes(clip.id)}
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
