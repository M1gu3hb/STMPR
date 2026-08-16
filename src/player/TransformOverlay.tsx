/**
 * On-canvas transform handles (react-moveable, MIT).
 *
 * The overlay mirrors the selected clip's *effective* rectangle — fit mode, crop,
 * uniform scale and the X/Y multipliers — in screen coordinates, and writes every
 * gesture straight back into the same `transform` the compositor and both
 * exporters read. There is no second coordinate model to drift.
 *
 * Snapping: centre, edges and thirds of the frame, plus a 5% safe-area inset.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import Moveable from 'react-moveable'
import { useStore, findAsset } from '../state/store.ts'
import { transport, useTime } from '../state/transport.ts'
import { DEFAULT_TRANSFORM } from '../state/factories.ts'
import type { Clip } from '../state/types.ts'
import { clipValue } from '../state/keyframes.ts'

/** The clip the handles operate on: selected, visual, and under the playhead. */
function useTargetClip(): Clip | undefined {
  const project = useStore((s) => s.project)
  const selectedClipId = useStore((s) => s.selectedClipId)
  const time = useTime()
  const clip = project.clips.find((c) => c.id === selectedClipId)
  if (!clip) return undefined
  if (clip.kind !== 'sequence' && clip.kind !== 'image' && clip.kind !== 'video') return undefined
  if (time < clip.start || time >= clip.start + clip.duration) return undefined
  return clip
}

export function TransformOverlay({
  canvasRef,
  disabled,
}: {
  canvasRef: React.RefObject<HTMLCanvasElement | null>
  disabled?: boolean
}) {
  const project = useStore((s) => s.project)
  const updateClip = useStore((s) => s.updateClip)
  const pushHistory = useStore((s) => s.pushHistory)
  const clip = useTargetClip()
  const targetRef = useRef<HTMLDivElement>(null)
  // Moveable needs the target as state (not a ref read during render).
  const [targetEl, setTargetEl] = useState<HTMLDivElement | null>(null)
  const [viewBox, setViewBox] = useState({ left: 0, top: 0, scale: 1 })
  const [, forceRender] = useState(0)

  useEffect(() => {
    setTargetEl(targetRef.current)
  }, [clip?.id])

  // Track the canvas's on-screen box so project px map to screen px.
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const measure = () => {
      const rect = canvas.getBoundingClientRect()
      const parent = canvas.offsetParent as HTMLElement | null
      const parentRect = parent?.getBoundingClientRect()
      setViewBox({
        left: rect.left - (parentRect?.left ?? 0),
        top: rect.top - (parentRect?.top ?? 0),
        scale: rect.width / Math.max(1, project.width),
      })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [canvasRef, project.width, project.height])

  const t = useMemo(() => {
    if (!clip) return null
    const local = Math.max(0, transport.getTime() - clip.start)
    const base = clip.transform ?? DEFAULT_TRANSFORM
    return {
      x: clipValue(clip, 'x', local, base.x),
      y: clipValue(clip, 'y', local, base.y),
      scale: clipValue(clip, 'scale', local, base.scale),
      rotation: clipValue(clip, 'rotation', local, base.rotation),
      scaleX: base.scaleX ?? 1,
      scaleY: base.scaleY ?? 1,
    }
  }, [clip])

  if (!clip || !t || disabled) return null

  // Media base size after fit (project px). Falls back to frame size when the
  // asset's natural dimensions are unknown.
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

  const w = Math.abs(baseW * t.scale * t.scaleX) * viewBox.scale
  const h = Math.abs(baseH * t.scale * t.scaleY) * viewBox.scale
  const cx = (project.width / 2 + t.x) * viewBox.scale + viewBox.left
  const cy = (project.height / 2 + t.y) * viewBox.scale + viewBox.top

  const frameW = project.width * viewBox.scale
  const frameH = project.height * viewBox.scale
  const safe = 0.05

  const patchTransform = (patch: Partial<NonNullable<Clip['transform']>>) => {
    updateClip(clip.id, {
      transform: { ...DEFAULT_TRANSFORM, ...clip.transform, ...patch },
    })
  }

  return (
    <>
      <div
        ref={targetRef}
        data-testid="transform-target"
        style={{
          position: 'absolute',
          left: cx - w / 2,
          top: cy - h / 2,
          width: w,
          height: h,
          transform: `rotate(${t.rotation}deg)`,
          cursor: 'move',
        }}
      />
      <Moveable
        target={targetEl}
        origin={false}
        draggable
        rotatable
        resizable
        keepRatio={false}
        throttleDrag={0}
        snappable
        snapThreshold={6}
        horizontalGuidelines={[
          viewBox.top,
          viewBox.top + frameH * safe,
          viewBox.top + frameH / 3,
          viewBox.top + frameH / 2,
          viewBox.top + (frameH * 2) / 3,
          viewBox.top + frameH * (1 - safe),
          viewBox.top + frameH,
        ]}
        verticalGuidelines={[
          viewBox.left,
          viewBox.left + frameW * safe,
          viewBox.left + frameW / 3,
          viewBox.left + frameW / 2,
          viewBox.left + (frameW * 2) / 3,
          viewBox.left + frameW * (1 - safe),
          viewBox.left + frameW,
        ]}
        onDragStart={() => pushHistory()}
        onDrag={(e) => {
          patchTransform({
            x: t.x + e.delta[0] / viewBox.scale,
            y: t.y + e.delta[1] / viewBox.scale,
          })
          // Delta accumulates against the live store value, so re-read each event.
          forceRender((n) => n + 1)
        }}
        onResizeStart={() => pushHistory()}
        onResize={(e) => {
          const sx = e.width / Math.max(1, baseW * viewBox.scale)
          const sy = e.height / Math.max(1, baseH * viewBox.scale)
          if (e.direction[0] !== 0 && e.direction[1] !== 0) {
            // Corner: uniform scale, multipliers reset — the intuitive gesture.
            patchTransform({ scale: Math.max(0.02, (sx + sy) / 2), scaleX: 1, scaleY: 1 })
          } else {
            // Edge: free scale on one axis via the multipliers.
            patchTransform({
              scaleX: Math.max(0.02, sx / Math.max(0.02, t.scale)),
              scaleY: Math.max(0.02, sy / Math.max(0.02, t.scale)),
            })
          }
          forceRender((n) => n + 1)
        }}
        onRotateStart={() => pushHistory()}
        onRotate={(e) => {
          patchTransform({ rotation: Math.round(e.rotation * 10) / 10 })
          forceRender((n) => n + 1)
        }}
      />
    </>
  )
}
