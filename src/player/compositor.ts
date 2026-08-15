/**
 * Frame compositor.
 *
 * `renderFrame` is the single source of truth for what a frame looks like. Both the
 * live preview and the exporter call it, so what the user sees is exactly what gets
 * recorded — there is no second rendering path to drift out of sync.
 *
 * Pipeline, in order:
 *   1. media + overlay effects are drawn into a content buffer
 *   2. the buffer is composited onto the output through the virtual camera
 *      (shake / zoom / handheld / motion blur)
 *   3. full-frame post passes run last (flash, glitch, vignette, transitions)
 */

import type { Clip, Project } from '../state/types'
import { assetRegistry, type DrawableFrame } from '../media/assetRegistry'
import { getEffect } from '../effects/catalog'
import {
  CAMERA_RENDERERS,
  OVERLAY_RENDERERS,
  POST_NEEDS_SOURCE,
  POST_RENDERERS,
  hashString,
  type CameraState,
  type EffectFrame,
} from '../effects/renderers'
import { applyChromaKey } from '../ai-tools/chromaKey'
import { drawText } from '../text/presets'
import { VIDEO_TRACK_ORDER } from '../state/store'
import { frameIndexAt } from '../core/time'

export interface RenderOptions {
  /** Playing back (video elements run freely) vs scrubbing (video elements seek). */
  playing?: boolean
}

const buffers: Record<string, HTMLCanvasElement> = {}

function buffer(name: string, w: number, h: number): HTMLCanvasElement {
  let c = buffers[name]
  if (!c) {
    c = document.createElement('canvas')
    buffers[name] = c
  }
  if (c.width !== w || c.height !== h) {
    c.width = w
    c.height = h
  }
  return c
}

function frameSize(frame: DrawableFrame): { w: number; h: number } {
  if (frame instanceof HTMLImageElement) {
    return { w: frame.naturalWidth || frame.width, h: frame.naturalHeight || frame.height }
  }
  return { w: frame.width, h: frame.height }
}

/** Index of the still that a stop-motion clip shows at `localTime`. */
export function sequenceFrameIndex(clip: Clip, localTime: number): number {
  return frameIndexAt(localTime, clip.fps ?? 12, clip.speed ?? 1)
}

export function clipIsActive(clip: Clip, time: number): boolean {
  return time >= clip.start && time < clip.start + clip.duration
}

function effectFrame(clip: Clip, time: number, w: number, h: number): EffectFrame {
  const local = time - clip.start
  const def = getEffect(clip.effectId)
  return {
    params: clip.params ?? {
      intensity: 0.6,
      size: 0.5,
      color: '#5b8cff',
      x: 0.5,
      y: 0.5,
      variant: def?.defaults.variant,
    },
    progress: Math.max(0, Math.min(1, local / Math.max(0.0001, clip.duration))),
    t: local,
    w,
    h,
    seed: hashString(clip.id),
  }
}

/**
 * Draws a still/video frame into the content buffer honouring transform and chroma key.
 * Images are scaled to cover the frame, so imported photos of any aspect fill the
 * canvas instead of sitting inside letterbox bars.
 */
function drawMedia(
  ctx: CanvasRenderingContext2D,
  clip: Clip,
  source: DrawableFrame,
  projW: number,
  projH: number,
  cacheKey: string,
) {
  let drawable: DrawableFrame = source

  if (clip.chroma?.enabled) {
    const keyed = applyChromaKey(source, clip.chroma, cacheKey)
    if (keyed) drawable = keyed
  }

  const { w: sw, h: sh } = frameSize(drawable)
  if (!sw || !sh) return

  const t = clip.transform ?? { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 }
  const cover = Math.max(projW / sw, projH / sh)
  const scale = cover * t.scale
  const dw = sw * scale
  const dh = sh * scale

  ctx.save()
  ctx.globalAlpha = Math.max(0, Math.min(1, t.opacity))
  ctx.translate(projW / 2 + t.x, projH / 2 + t.y)
  if (t.rotation) ctx.rotate((t.rotation * Math.PI) / 180)
  ctx.drawImage(drawable, -dw / 2, -dh / 2, dw, dh)
  ctx.restore()
}

/** Keeps a <video> element roughly in step with the timeline. */
function syncVideo(video: HTMLVideoElement, localTime: number, playing: boolean) {
  if (video.readyState < 2) return
  const target = Math.min(localTime, Math.max(0, (video.duration || 0) - 0.05))
  if (playing) {
    // Only correct when drift becomes visible; seeking every frame stutters badly.
    if (Math.abs(video.currentTime - target) > 0.34) video.currentTime = target
    if (video.paused) void video.play().catch(() => {})
  } else {
    if (!video.paused) video.pause()
    if (Math.abs(video.currentTime - target) > 0.04) video.currentTime = target
  }
}

export function renderFrame(
  ctx: CanvasRenderingContext2D,
  project: Project,
  time: number,
  options: RenderOptions = {},
) {
  const { width: w, height: h } = project
  const playing = options.playing ?? false

  const active = project.clips.filter((c) => clipIsActive(c, time))

  // ---- 1. camera state from all active camera effects -------------------
  const cam: CameraState = { x: 0, y: 0, scale: 1, rotation: 0, blur: 0 }
  for (const clip of active) {
    const def = getEffect(clip.effectId)
    if (clip.kind !== 'effect' || !def || def.layer !== 'camera') continue
    CAMERA_RENDERERS[def.id]?.(cam, effectFrame(clip, time, w, h))
  }

  // ---- 2. content buffer: media and overlay effects ---------------------
  const content = buffer('content', w, h)
  const cctx = content.getContext('2d')
  if (!cctx) return
  cctx.setTransform(1, 0, 0, 1, 0, 0)
  cctx.clearRect(0, 0, w, h)
  cctx.globalCompositeOperation = 'source-over'
  cctx.globalAlpha = 1

  // Bottom-up: VIDEO 1 is the base plate, VIDEO 3 composites last.
  for (const trackId of VIDEO_TRACK_ORDER) {
    const track = project.tracks.find((t) => t.id === trackId)
    if (!track || track.hidden) continue

    for (const clip of active) {
      if (clip.trackId !== trackId) continue
      const local = time - clip.start

      if (clip.kind === 'sequence' || clip.kind === 'image') {
        const index = clip.kind === 'image' ? 0 : sequenceFrameIndex(clip, local)
        const frame = assetRegistry.getFrame(clip.assetId, index)
        if (frame) drawMedia(cctx, clip, frame, w, h, `${clip.id}:${index}`)
      } else if (clip.kind === 'video') {
        const video = assetRegistry.getVideo(clip.assetId)
        if (video) {
          syncVideo(video, local * (clip.speed ?? 1), playing)
          if (video.readyState >= 2) drawMedia(cctx, clip, video as never, w, h, `${clip.id}:v`)
        }
      } else if (clip.kind === 'text' && clip.text) {
        // Short fade at both ends so titles never pop on and off.
        const fade = Math.min(1, local / 0.25) * Math.min(1, (clip.duration - local) / 0.25)
        drawText(cctx, clip.text, w, h, Math.max(0, fade))
      } else if (clip.kind === 'effect') {
        const def = getEffect(clip.effectId)
        if (def?.layer === 'overlay') {
          OVERLAY_RENDERERS[def.id]?.(cctx, effectFrame(clip, time, w, h))
        }
      }
    }
  }

  // ---- 3. composite through the virtual camera --------------------------
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.globalAlpha = 1
  ctx.globalCompositeOperation = 'source-over'
  ctx.fillStyle = '#000000'
  ctx.fillRect(0, 0, w, h)

  ctx.save()
  ctx.translate(w / 2 + cam.x, h / 2 + cam.y)
  ctx.rotate(cam.rotation)
  ctx.scale(cam.scale, cam.scale)
  ctx.translate(-w / 2, -h / 2)
  if (cam.blur > 0.2) ctx.filter = `blur(${cam.blur.toFixed(1)}px)`
  ctx.drawImage(content, 0, 0)
  ctx.filter = 'none'
  ctx.restore()

  // ---- 4. full-frame post passes ----------------------------------------
  const posts = active.filter((c) => {
    const def = getEffect(c.effectId)
    return c.kind === 'effect' && def?.layer === 'post'
  })

  for (const clip of posts) {
    const def = getEffect(clip.effectId)!
    const renderer = POST_RENDERERS[def.id]
    if (!renderer) continue

    let src: HTMLCanvasElement | null = null
    if (POST_NEEDS_SOURCE.has(def.id)) {
      src = buffer('post-src', w, h)
      const sctx = src.getContext('2d')!
      sctx.setTransform(1, 0, 0, 1, 0, 0)
      sctx.globalCompositeOperation = 'source-over'
      sctx.globalAlpha = 1
      sctx.clearRect(0, 0, w, h)
      sctx.drawImage(ctx.canvas, 0, 0)
    }

    ctx.setTransform(1, 0, 0, 1, 0, 0)
    renderer(ctx, effectFrame(clip, time, w, h), src)
  }

  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.globalAlpha = 1
  ctx.filter = 'none'
}

/** Pauses every <video> used by the project — called when playback stops. */
export function pauseAllVideos(project: Project) {
  for (const clip of project.clips) {
    if (clip.kind !== 'video') continue
    const v = assetRegistry.getVideo(clip.assetId)
    if (v && !v.paused) v.pause()
  }
}
