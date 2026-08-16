/**
 * Preview drawing layer for masks, GrabCut and the tracking region.
 *
 * Pointer positions are mapped from screen space through the clip's *inverse*
 * transform (fit, crop, scale, rotation, flip) into normalised media coordinates
 * — the space masks are stored in — so a mask drawn over a rotated, scaled clip
 * lands exactly where the cursor was.
 */

import { useRef, useState } from 'react'
import { useStore, findAsset, uid, type MaskTool } from '../state/store.ts'
import { transport } from '../state/transport.ts'
import { effectiveTransform } from './compositor.ts'
import type { Clip, MaskShape } from '../state/types.ts'

interface MediaPoint {
  x: number
  y: number
}

/** Screen → normalised media coordinates, inverting the drawMedia pipeline. */
function toMediaPoint(
  clientX: number,
  clientY: number,
  canvas: HTMLCanvasElement,
  clip: Clip,
): MediaPoint | null {
  const project = useStore.getState().project
  const rect = canvas.getBoundingClientRect()
  const viewScale = rect.width / Math.max(1, project.width)
  const px = (clientX - rect.left) / viewScale
  const py = (clientY - rect.top) / viewScale

  const local = Math.max(0, transport.getTime() - clip.start)
  const t = effectiveTransform(project, clip, local)

  const asset = findAsset(project, clip.assetId)
  const naturalW = asset?.width || project.width
  const naturalH = asset?.height || project.height
  const crop = clip.crop
  const sw = (crop ? Math.max(0.01, crop.w) : 1) * naturalW
  const sh = (crop ? Math.max(0.01, crop.h) : 1) * naturalH

  const fit = clip.fitMode ?? 'cover'
  let baseW: number
  let baseH: number
  if (fit === 'stretch') {
    baseW = project.width
    baseH = project.height
  } else {
    const factor =
      fit === 'contain'
        ? Math.min(project.width / sw, project.height / sh)
        : Math.max(project.width / sw, project.height / sh)
    baseW = sw * factor
    baseH = sh * factor
  }
  const dw = baseW * t.scale * (t.scaleX ?? 1)
  const dh = baseH * t.scale * (t.scaleY ?? 1)
  if (!dw || !dh) return null

  // Undo translate → rotate → flip.
  let dx = px - (project.width / 2 + t.x)
  let dy = py - (project.height / 2 + t.y)
  if (t.rotation) {
    const angle = (-t.rotation * Math.PI) / 180
    const rx = dx * Math.cos(angle) - dy * Math.sin(angle)
    const ry = dx * Math.sin(angle) + dy * Math.cos(angle)
    dx = rx
    dy = ry
  }
  if (t.flipH) dx = -dx
  if (t.flipV) dy = -dy

  const u = dx / dw + 0.5
  const v = dy / dh + 0.5
  // Back through the crop into full-media coordinates.
  const mx = (crop?.x ?? 0) + u * (crop?.w ?? 1)
  const my = (crop?.y ?? 0) + v * (crop?.h ?? 1)
  return { x: mx, y: my }
}

const BRUSH_RADIUS = 0.035

export function MaskOverlay({ canvasRef }: { canvasRef: React.RefObject<HTMLCanvasElement | null> }) {
  const maskTool = useStore((s) => s.maskTool)
  const setMaskTool = useStore((s) => s.setMaskTool)
  const selectedClipId = useStore((s) => s.selectedClipId)
  const project = useStore((s) => s.project)
  const updateClip = useStore((s) => s.updateClip)
  const pushHistory = useStore((s) => s.pushHistory)
  const setGcDraft = useStore((s) => s.setGcDraft)
  const setTrackRegion = useStore((s) => s.setTrackRegion)

  const clip = project.clips.find((c) => c.id === selectedClipId)
  const [dragStart, setDragStart] = useState<MediaPoint | null>(null)
  const [dragCurrent, setDragCurrent] = useState<MediaPoint | null>(null)
  const strokeRef = useRef<number[]>([])
  const polygonRef = useRef<number[]>([])

  if (maskTool === 'off' || !clip) return null
  const isVisual = clip.kind === 'sequence' || clip.kind === 'image' || clip.kind === 'video'
  if (!isVisual) return null

  const commitShape = (shape: MaskShape) => {
    pushHistory()
    const mask = clip.mask ?? {
      enabled: true,
      shapes: [],
      feather: 0,
      expand: 0,
      invert: false,
    }
    updateClip(clip.id, { mask: { ...mask, enabled: true, shapes: [...mask.shapes, shape] } })
  }

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const canvas = canvasRef.current
    if (!canvas) return
    const p = toMediaPoint(e.clientX, e.clientY, canvas, clip)
    if (!p) return
    e.currentTarget.setPointerCapture(e.pointerId)

    if (maskTool === 'polygon') {
      polygonRef.current.push(p.x, p.y)
      setDragCurrent(p)
      return
    }
    if (maskTool === 'brush' || maskTool === 'erase' || maskTool === 'gc-fg' || maskTool === 'gc-bg') {
      strokeRef.current = [p.x, p.y]
      setDragCurrent(p)
      return
    }
    setDragStart(p)
    setDragCurrent(p)
  }

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.buttons !== 1) return
    const canvas = canvasRef.current
    if (!canvas) return
    const p = toMediaPoint(e.clientX, e.clientY, canvas, clip)
    if (!p) return
    if (maskTool === 'brush' || maskTool === 'erase' || maskTool === 'gc-fg' || maskTool === 'gc-bg') {
      strokeRef.current.push(p.x, p.y)
    }
    setDragCurrent(p)
  }

  const onPointerUp = () => {
    const start = dragStart
    const end = dragCurrent

    if (maskTool === 'rect' || maskTool === 'ellipse' || maskTool === 'gc-rect' || maskTool === 'track-region') {
      if (!start || !end) return
      const x = Math.min(start.x, end.x)
      const y = Math.min(start.y, end.y)
      const w = Math.abs(end.x - start.x)
      const h = Math.abs(end.y - start.y)
      setDragStart(null)
      setDragCurrent(null)
      if (w < 0.01 || h < 0.01) return

      if (maskTool === 'gc-rect') {
        setGcDraft((d) => ({ ...d, rect: { x, y, w, h } }))
        setMaskTool('off')
        return
      }
      if (maskTool === 'track-region') {
        setTrackRegion({ x, y, w, h })
        setMaskTool('off')
        return
      }
      commitShape({ id: uid('shape'), kind: maskTool, x, y, w, h })
      return
    }

    if (maskTool === 'brush' || maskTool === 'erase') {
      if (strokeRef.current.length >= 2) {
        commitShape({
          id: uid('shape'),
          kind: 'brush',
          points: [...strokeRef.current],
          radius: BRUSH_RADIUS,
          erase: maskTool === 'erase',
        })
      }
      strokeRef.current = []
      setDragCurrent(null)
      return
    }

    if (maskTool === 'gc-fg' || maskTool === 'gc-bg') {
      if (strokeRef.current.length >= 2) {
        const kind = maskTool === 'gc-fg' ? ('fg' as const) : ('bg' as const)
        const points = [...strokeRef.current]
        setGcDraft((d) => ({ ...d, strokes: [...d.strokes, { points, radius: 0.02, kind }] }))
      }
      strokeRef.current = []
      setDragCurrent(null)
    }
  }

  const onDoubleClick = () => {
    if (maskTool !== 'polygon') return
    if (polygonRef.current.length >= 6) {
      commitShape({ id: uid('shape'), kind: 'polygon', points: [...polygonRef.current] })
    }
    polygonRef.current = []
    setDragCurrent(null)
  }

  return (
    <div
      key={`${maskTool}:${clip.id}`}
      data-testid="mask-overlay"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onDoubleClick={onDoubleClick}
      className="absolute inset-0 z-10 cursor-crosshair"
      title={
        maskTool === 'polygon'
          ? 'Clic añade vértices · doble clic cierra el polígono'
          : 'Arrastra para dibujar'
      }
    >
      <span className="pointer-events-none absolute left-1/2 top-2 -translate-x-1/2 rounded-md bg-black/70 px-2.5 py-1 text-[11px] text-white">
        {
          {
            rect: 'Máscara: rectángulo',
            ellipse: 'Máscara: elipse',
            polygon: 'Máscara: polígono (doble clic cierra)',
            brush: 'Máscara: pincel',
            erase: 'Máscara: borrador',
            'gc-rect': 'GrabCut: rodea el sujeto',
            'gc-fg': 'GrabCut: marca el sujeto',
            'gc-bg': 'GrabCut: marca el fondo',
            'track-region': 'Seguimiento: rodea el objeto',
            off: '',
          }[maskTool as Exclude<MaskTool, never>]
        }
      </span>
    </div>
  )
}
