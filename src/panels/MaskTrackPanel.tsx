/**
 * Masks, GrabCut and object tracking — the panel side.
 *
 * Drawing happens on the preview via MaskOverlay (armed from here); this panel
 * owns parameters (feather/expand/invert/matte view), the GrabCut run and the
 * tracking run, both with real progress and cancellation. Everything lands in
 * serialisable clip state that the compositor and both exporters read.
 */

import { useRef, useState } from 'react'
import {
  Brush,
  Circle,
  Crosshair,
  Eraser,
  Hexagon,
  Loader2,
  Play,
  Square,
  SquareDashed,
  Trash2,
  X,
} from 'lucide-react'
import { useStore, uid, type MaskTool } from '../state/store.ts'
import { transport } from '../state/transport.ts'
import { resolveClipStill } from '../player/compositor.ts'
import { blobStore } from '../media/assetRegistry.ts'
import { ensureMaskBitmap } from '../ai-tools/maskRenderer.ts'
import { persistBlob } from '../persistence/projectRepository.ts'
import { OPENCV_DOWNLOAD_MB, opencvLoaded } from '../ai-tools/opencv.ts'
import { Badge, Slider, Toggle } from '../ui/primitives'
import type { Clip } from '../state/types.ts'

function useTargetClip(): Clip | undefined {
  const project = useStore((s) => s.project)
  const selectedClipId = useStore((s) => s.selectedClipId)
  const clip = project.clips.find((c) => c.id === selectedClipId)
  if (!clip) return undefined
  if (clip.kind !== 'sequence' && clip.kind !== 'image' && clip.kind !== 'video') return undefined
  return clip
}

function ToolButton({
  tool,
  icon,
  label,
}: {
  tool: MaskTool
  icon: React.ReactNode
  label: string
}) {
  const maskTool = useStore((s) => s.maskTool)
  const setMaskTool = useStore((s) => s.setMaskTool)
  const active = maskTool === tool
  return (
    <button
      type="button"
      onClick={() => setMaskTool(active ? 'off' : tool)}
      title={label}
      data-testid={`tool-${tool}`}
      className={[
        'flex h-7 w-7 items-center justify-center rounded-md transition',
        active ? 'bg-accent text-white' : 'bg-panel-3 text-ink-dim hover:text-ink',
      ].join(' ')}
    >
      {icon}
    </button>
  )
}

export function MaskSection() {
  const clip = useTargetClip()
  const updateClip = useStore((s) => s.updateClip)
  const pushHistory = useStore((s) => s.pushHistory)

  if (!clip) {
    return (
      <p className="mx-4 rounded-xl border border-line-soft bg-panel-2 p-3 text-[11px] leading-relaxed text-ink-faint">
        Selecciona un clip visual para enmascararlo.
      </p>
    )
  }

  const mask = clip.mask ?? { enabled: false, shapes: [], feather: 0, expand: 0, invert: false }
  const patch = (next: Partial<typeof mask>) => {
    updateClip(clip.id, { mask: { ...mask, ...next } })
  }

  return (
    <div className="mx-4 flex flex-col gap-3 rounded-xl border border-line-soft bg-panel-2 p-3">
      <Toggle
        checked={mask.enabled}
        onChange={(enabled) => {
          pushHistory()
          patch({ enabled })
        }}
        label={mask.enabled ? 'Máscara activada' : 'Máscara desactivada'}
      />

      <div className="flex items-center gap-1.5">
        <span className="mr-1 text-[10.5px] text-ink-dim">Dibujar:</span>
        <ToolButton tool="rect" icon={<Square size={12} />} label="Rectángulo" />
        <ToolButton tool="ellipse" icon={<Circle size={12} />} label="Elipse" />
        <ToolButton tool="polygon" icon={<Hexagon size={12} />} label="Polígono (doble clic cierra)" />
        <ToolButton tool="brush" icon={<Brush size={12} />} label="Pincel (añade)" />
        <ToolButton tool="erase" icon={<Eraser size={12} />} label="Borrador (resta)" />
        {mask.shapes.length > 0 && (
          <button
            type="button"
            onClick={() => {
              pushHistory()
              patch({ shapes: mask.shapes.slice(0, -1) })
            }}
            title="Deshacer el último trazo"
            className="ml-auto rounded-md bg-panel-3 p-1.5 text-ink-dim transition hover:text-ink"
          >
            <X size={12} />
          </button>
        )}
      </div>

      <div className={mask.enabled ? 'flex flex-col gap-3' : 'pointer-events-none flex flex-col gap-3 opacity-40'}>
        <Slider
          label="Feather (borde suave)"
          min={0}
          max={1}
          value={mask.feather}
          onCommit={pushHistory}
          onChange={(feather) => patch({ feather })}
          format={(v) => `${Math.round(v * 100)}%`}
        />
        <Slider
          label="Expandir / contraer"
          min={-1}
          max={1}
          step={0.05}
          value={mask.expand}
          onCommit={pushHistory}
          onChange={(expand) => patch({ expand })}
          format={(v) => `${v > 0 ? '+' : ''}${Math.round(v * 100)}%`}
        />
        <div className="flex gap-3">
          <Toggle
            checked={mask.invert}
            onChange={(invert) => {
              pushHistory()
              patch({ invert })
            }}
            label="Invertir"
          />
          <Toggle
            checked={mask.viewMatte ?? false}
            onChange={(viewMatte) => patch({ viewMatte })}
            label="Ver matte"
          />
        </div>
      </div>

      <div className="flex items-center justify-between">
        <span className="font-mono text-[10px] text-ink-faint">
          {mask.shapes.length} trazo(s){mask.bitmapBlobId ? ' + matte GrabCut' : ''}
        </span>
        {(mask.shapes.length > 0 || mask.bitmapBlobId) && (
          <button
            type="button"
            onClick={() => {
              pushHistory()
              patch({ shapes: [], bitmapBlobId: undefined })
            }}
            className="flex items-center gap-1 rounded-md px-2 py-1 text-[10.5px] text-ink-dim transition hover:text-red-300"
          >
            <Trash2 size={11} /> Vaciar máscara
          </button>
        )}
      </div>
    </div>
  )
}

export function GrabCutSection() {
  const clip = useTargetClip()
  const updateClip = useStore((s) => s.updateClip)
  const pushHistory = useStore((s) => s.pushHistory)
  const showToast = useStore((s) => s.showToast)
  const gcDraft = useStore((s) => s.gcDraft)
  const setGcDraft = useStore((s) => s.setGcDraft)
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState(0)
  const abortRef = useRef<AbortController | null>(null)

  const run = async () => {
    if (!clip || !gcDraft.rect) return
    setRunning(true)
    setProgress(0)
    abortRef.current = new AbortController()
    try {
      const project = useStore.getState().project
      const local = Math.max(0, transport.getTime() - clip.start)
      const still = resolveClipStill(project, clip, local)
      if (!still) throw new Error('Coloca el playhead sobre el clip para segmentar ese frame.')

      const { runGrabCut } = await import('../ai-tools/grabcut.ts')
      const result = await runGrabCut({
        source: still,
        rect: gcDraft.rect,
        strokes: gcDraft.strokes,
        onProgress: setProgress,
        signal: abortRef.current.signal,
      })

      // The matte is a blob like any medium: persisted atomically, GC-safe,
      // remapped by .stmpr.
      const blobId = uid('blob')
      blobStore.put(blobId, result.blob)
      const persisted = await persistBlob(blobId, result.blob)
      // Decode into the mask cache BEFORE the state change so the very first
      // re-render already composites the matte (no empty-mask flash).
      await ensureMaskBitmap(blobId)

      pushHistory()
      const mask = clip.mask ?? { enabled: true, shapes: [], feather: 0, expand: 0, invert: false }
      updateClip(clip.id, {
        mask: { ...mask, enabled: true, bitmapBlobId: blobId },
      })
      setGcDraft({ rect: null, strokes: [] })
      showToast(
        persisted
          ? 'Sujeto segmentado con GrabCut. Refina con feather/expandir si hace falta.'
          : 'Segmentado, pero el matte NO se guardó en disco (¿sin espacio?). Reintenta desde la barra superior.',
      )
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'La segmentación falló.')
    } finally {
      setRunning(false)
      abortRef.current = null
    }
  }

  if (!clip) return null

  return (
    <div className="mx-4 flex flex-col gap-2.5 rounded-xl border border-line-soft bg-panel-2 p-3">
      <div className="flex items-center gap-2">
        <span className="text-xs font-semibold text-ink">GrabCut</span>
        <Badge>OpenCV local</Badge>
      </div>

      <div className="flex items-center gap-1.5">
        <ToolButton tool="gc-rect" icon={<SquareDashed size={12} />} label="Rodear el sujeto" />
        <ToolButton tool="gc-fg" icon={<Brush size={12} />} label="Marcar sujeto (refinar)" />
        <ToolButton tool="gc-bg" icon={<Eraser size={12} />} label="Marcar fondo (refinar)" />
        <span className="ml-auto font-mono text-[10px] text-ink-faint">
          {gcDraft.rect ? 'recuadro listo' : 'sin recuadro'} · {gcDraft.strokes.length} refino(s)
        </span>
      </div>

      {running ? (
        <div className="flex items-center gap-2">
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-panel-3">
            <div
              className="h-full bg-gradient-to-r from-accent to-accent-2 transition-[width]"
              style={{ width: `${progress * 100}%` }}
            />
          </div>
          <button
            type="button"
            onClick={() => abortRef.current?.abort()}
            className="rounded-md border border-line px-2 py-1 text-[10.5px] text-ink-dim hover:text-red-300"
          >
            Cancelar
          </button>
        </div>
      ) : (
        <button
          type="button"
          disabled={!gcDraft.rect}
          onClick={() => void run()}
          data-testid="grabcut-run"
          className="flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-accent to-accent-2 px-3 py-2 text-xs font-semibold text-white transition hover:brightness-110 disabled:opacity-40"
        >
          {running ? <Loader2 size={13} className="animate-spin" /> : <Crosshair size={13} />}
          Segmentar el frame actual
        </button>
      )}

      <p className="text-[10.5px] leading-relaxed text-ink-faint">
        100 % local (OpenCV.js servido desde este mismo origen
        {opencvLoaded() ? '' : `; primera vez descarga ~${OPENCV_DOWNLOAD_MB} MB`}). El
        resultado se guarda como matte del clip y viaja en el proyecto y el .stmpr.
      </p>
    </div>
  )
}

export function TrackingSection() {
  const clip = useTargetClip()
  const updateClip = useStore((s) => s.updateClip)
  const pushHistory = useStore((s) => s.pushHistory)
  const showToast = useStore((s) => s.showToast)
  const trackRegion = useStore((s) => s.trackRegion)
  const setTrackRegion = useStore((s) => s.setTrackRegion)
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState(0)
  const abortRef = useRef<AbortController | null>(null)

  const run = async () => {
    if (!clip || !trackRegion) return
    setRunning(true)
    setProgress(0)
    abortRef.current = new AbortController()
    try {
      const { trackClip } = await import('../ai-tools/tracker.ts')
      const points = await trackClip({
        project: useStore.getState().project,
        clip,
        region: trackRegion,
        onProgress: setProgress,
        signal: abortRef.current.signal,
      })
      pushHistory()
      updateClip(clip.id, {
        motionTrack: {
          enabled: true,
          region: trackRegion,
          points,
          applyTo: clip.motionTrack?.applyTo ?? 'transform',
        },
      })
      setTrackRegion(null)
      const avgConfidence = points.reduce((s, p) => s + p.confidence, 0) / points.length
      showToast(
        `Seguimiento completado: ${points.length} frames, confianza media ${(avgConfidence * 100).toFixed(0)}%.`,
      )
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'El seguimiento falló.')
    } finally {
      setRunning(false)
      abortRef.current = null
    }
  }

  if (!clip) return null
  const track = clip.motionTrack

  /** Manual correction: shift the trajectory from the current frame onward. */
  const nudge = (dx: number, dy: number) => {
    if (!track) return
    const project = useStore.getState().project
    const local = Math.max(0, transport.getTime() - clip.start)
    const tickNow = Math.round(local * (clip.fps ?? project.fps) * (clip.speed ?? 1))
    pushHistory()
    updateClip(clip.id, {
      motionTrack: {
        ...track,
        points: track.points.map((p) =>
          p.tick >= tickNow ? { ...p, dx: p.dx + dx, dy: p.dy + dy } : p,
        ),
      },
    })
  }

  return (
    <div className="mx-4 flex flex-col gap-2.5 rounded-xl border border-line-soft bg-panel-2 p-3">
      <div className="flex items-center gap-2">
        <span className="text-xs font-semibold text-ink">Seguir objeto</span>
        <Badge>Lucas-Kanade</Badge>
      </div>

      <div className="flex items-center gap-1.5">
        <ToolButton tool="track-region" icon={<SquareDashed size={12} />} label="Rodear el objeto a seguir" />
        <span className="ml-auto font-mono text-[10px] text-ink-faint">
          {trackRegion ? 'zona lista' : track ? `${track.points.length} frames seguidos` : 'sin zona'}
        </span>
      </div>

      {running ? (
        <div className="flex items-center gap-2">
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-panel-3">
            <div
              className="h-full bg-gradient-to-r from-accent to-accent-2 transition-[width]"
              style={{ width: `${progress * 100}%` }}
            />
          </div>
          <button
            type="button"
            onClick={() => abortRef.current?.abort()}
            className="rounded-md border border-line px-2 py-1 text-[10.5px] text-ink-dim hover:text-red-300"
          >
            Cancelar
          </button>
        </div>
      ) : (
        <button
          type="button"
          disabled={!trackRegion}
          onClick={() => void run()}
          data-testid="track-run"
          className="flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-accent to-accent-2 px-3 py-2 text-xs font-semibold text-white transition hover:brightness-110 disabled:opacity-40"
        >
          <Play size={12} fill="currentColor" /> Seguir durante el clip
        </button>
      )}

      {track && (
        <>
          <div className="flex items-center gap-2">
            <Toggle
              checked={track.enabled}
              onChange={(enabled) => {
                pushHistory()
                updateClip(clip.id, { motionTrack: { ...track, enabled } })
              }}
              label={track.enabled ? 'Trayectoria aplicada' : 'Trayectoria pausada'}
            />
            <select
              value={track.applyTo}
              onChange={(e) => {
                pushHistory()
                updateClip(clip.id, {
                  motionTrack: { ...track, applyTo: e.target.value as 'transform' | 'mask' },
                })
              }}
              className="ml-auto rounded-lg border border-line bg-panel-3 px-1.5 py-1 text-[10.5px] text-ink-dim outline-none"
              data-testid="track-applyto"
            >
              <option value="transform">Mueve el clip</option>
              <option value="mask">Mueve la máscara</option>
            </select>
          </div>

          <div className="flex items-center gap-1.5">
            <span className="text-[10.5px] text-ink-dim">Corregir desde aquí:</span>
            {(
              [
                ['←', -0.01, 0],
                ['→', 0.01, 0],
                ['↑', 0, -0.01],
                ['↓', 0, 0.01],
              ] as const
            ).map(([label, dx, dy]) => (
              <button
                key={label}
                type="button"
                onClick={() => nudge(dx, dy)}
                className="h-6 w-6 rounded-md bg-panel-3 text-[11px] text-ink-dim transition hover:text-ink"
              >
                {label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => {
                pushHistory()
                updateClip(clip.id, { motionTrack: undefined })
              }}
              className="ml-auto flex items-center gap-1 rounded-md px-2 py-1 text-[10.5px] text-ink-dim transition hover:text-red-300"
            >
              <Trash2 size={11} /> Borrar
            </button>
          </div>
          <p className="font-mono text-[9.5px] text-ink-faint">
            Confianza mín: {(Math.min(...track.points.map((p) => p.confidence)) * 100).toFixed(0)}% ·
            los huecos se interpolan linealmente
          </p>
        </>
      )}
    </div>
  )
}
