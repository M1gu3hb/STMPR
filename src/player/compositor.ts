/**
 * Frame compositor.
 *
 * `renderFrame` is the single source of truth for what a frame looks like. The live
 * preview, thumbnails and both exporters call it, so what the user sees is exactly
 * what gets recorded — there is no second rendering path to drift out of sync.
 *
 * Pipeline, in order:
 *   1. media + overlay effects are drawn into a content buffer
 *   2. the buffer is composited onto the output through the virtual camera
 *      (shake / zoom / handheld / motion blur)
 *   3. full-frame post passes run last (flash, glitch, vignette, transitions)
 *
 * Media decoding is asynchronous; `prepareFrame` awaits every still and video frame
 * a timestamp needs, so export composes complete frames and playback can prefetch.
 */

import type { Clip, Project, Transform } from '../state/types.ts'
import {
  assetRegistry,
  ensureDecoded,
  getDecoded,
  type DrawableFrame,
} from '../media/assetRegistry.ts'
import { getEffect } from '../effects/catalog.ts'
import {
  CAMERA_RENDERERS,
  OVERLAY_RENDERERS,
  POST_NEEDS_SOURCE,
  POST_RENDERERS,
  hashString,
  type CameraState,
  type EffectFrame,
} from '../effects/renderers.ts'
import { applyChromaKey, PREVIEW_KEY_MAX_DIMENSION } from '../ai-tools/chromaKey.ts'
import { applyClipMask, ensureMaskBitmap } from '../ai-tools/maskRenderer.ts'
import { clipValue } from '../state/keyframes.ts'
import { drawableSize, type DrawableSource } from '../media/drawable.ts'
import { getVideoDecoder, type DecodedVideoFrame } from '../media/videoDecoder.ts'
import { drawText } from '../text/presets.ts'
import {
  assetTicks,
  clipSourceSeconds,
  clipSourceTick,
  findAsset,
  trackActive,
  videoTracksBottomUp,
} from '../state/store.ts'
import { frameIndexAtTick } from '../core/time.ts'

export interface RenderOptions {
  /** Playing back (video elements run freely) vs scrubbing (video elements seek). */
  playing?: boolean
  /** Export mode: video elements are seeked exactly, never left free-running. */
  exact?: boolean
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

/** Index of the still that a stop-motion clip shows at `localTime` (offset-aware). */
export function sequenceFrameIndex(clip: Clip, localTime: number): number {
  return clipSourceTick(clip, localTime)
}

export function clipIsActive(clip: Clip, time: number): boolean {
  return time >= clip.start && time < clip.start + clip.duration
}

/**
 * Resolves the still a sequence/image clip shows at `localTime`:
 * frames[] assets honour holds, disabled frames and the clip's source tick offset;
 * provider assets index directly.
 */
function resolveSequenceFrame(
  project: Project,
  clip: Clip,
  localTime: number,
): { frame?: DrawableFrame; frameKey: string } {
  const asset = findAsset(project, clip.assetId)
  // Passing the tick count keeps a pinned (split/trimmed) clip inside its own
  // window instead of spilling into the next scene's photographs.
  const tick =
    clip.kind === 'image'
      ? 0
      : clipSourceTick(clip, Math.max(0, localTime), assetTicks(asset))

  if (asset?.frames) {
    const index = frameIndexAtTick(asset.frames, tick)
    if (index < 0) return { frameKey: 'none' }
    const blobId = asset.frames[index].blobId
    return { frame: getDecoded(blobId), frameKey: blobId }
  }

  return {
    frame: assetRegistry.getProviderFrame(clip.assetId, tick),
    frameKey: `p${Math.min(tick, assetRegistry.providerFrameCount(clip.assetId) - 1)}`,
  }
}

/** The blob a sequence clip needs at `localTime`, for prefetch/prepare. */
function sequenceBlobAt(project: Project, clip: Clip, localTime: number): string | null {
  const asset = findAsset(project, clip.assetId)
  if (!asset?.frames) return null
  const tick =
    clip.kind === 'image'
      ? 0
      : clipSourceTick(clip, Math.max(0, localTime), assetTicks(asset))
  const index = frameIndexAtTick(asset.frames, tick)
  return index >= 0 ? asset.frames[index].blobId : null
}

function effectFrame(clip: Clip, time: number, w: number, h: number): EffectFrame {
  const phase = clip.phaseOffsetSec ?? 0
  const local = time - clip.start + phase
  const total = clip.sourceDurationSec ?? clip.duration + phase
  const def = getEffect(clip.effectId)
  const base = clip.params ?? {
    intensity: 0.6,
    size: 0.5,
    color: '#5b8cff',
    x: 0.5,
    y: 0.5,
    variant: def?.defaults.variant,
  }
  return {
    params: {
      ...base,
      // Animated effect parameters; times are clip-local (without the phase).
      intensity: clipValue(clip, 'intensity', time - clip.start, base.intensity),
      size: clipValue(clip, 'size', time - clip.start, base.size),
    },
    progress: Math.max(0, Math.min(1, local / Math.max(0.0001, total))),
    t: local,
    w,
    h,
    // Per-clip seed: split copies it (both halves are one animation), a newly
    // placed effect gets its own. Legacy clips fall back to the old name hash so
    // saved projects keep rendering exactly as they did.
    seed: clip.effectSeed ?? hashString(clip.effectId ?? clip.id),
  }
}

/**
 * The transform a clip actually shows at `localTime`: static values overridden by
 * keyframes, plus the motion-tracking offset when a trajectory drives the transform.
 */
export function effectiveTransform(
  project: Project,
  clip: Clip,
  localTime: number,
): Required<Pick<Transform, 'x' | 'y' | 'scale' | 'rotation' | 'opacity'>> &
  Pick<Transform, 'scaleX' | 'scaleY' | 'flipH' | 'flipV'> {
  const t = clip.transform ?? { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 }
  let x = clipValue(clip, 'x', localTime, t.x)
  let y = clipValue(clip, 'y', localTime, t.y)

  const track = clip.motionTrack
  if (track?.enabled && track.applyTo === 'transform' && track.points.length > 0) {
    const offset = motionOffsetAt(project, clip, localTime)
    x += offset.dx
    y += offset.dy
  }

  return {
    x,
    y,
    scale: clipValue(clip, 'scale', localTime, t.scale),
    rotation: clipValue(clip, 'rotation', localTime, t.rotation),
    opacity: clipValue(clip, 'opacity', localTime, t.opacity),
    scaleX: t.scaleX,
    scaleY: t.scaleY,
    flipH: t.flipH,
    flipV: t.flipV,
  }
}

/**
 * Motion-tracking offset at `localTime`, in project pixels. Points are stored per
 * source tick with normalised media deltas; gaps interpolate linearly.
 */
export function motionOffsetAt(
  project: Project,
  clip: Clip,
  localTime: number,
): { dx: number; dy: number } {
  const track = clip.motionTrack
  if (!track || track.points.length === 0) return { dx: 0, dy: 0 }

  const asset = findAsset(project, clip.assetId)
  const tick =
    clip.kind === 'video'
      ? Math.round(videoSourceTime(project, clip, localTime) * (clip.fps ?? project.fps))
      : clipSourceTick(clip, Math.max(0, localTime), assetTicks(asset))

  const pts = track.points
  let a = pts[0]
  let b = pts[pts.length - 1]
  for (let i = 0; i < pts.length; i++) {
    if (pts[i].tick <= tick) a = pts[i]
    if (pts[i].tick >= tick) {
      b = pts[i]
      break
    }
  }
  const span = b.tick - a.tick
  const f = span <= 0 ? 0 : Math.max(0, Math.min(1, (tick - a.tick) / span))
  const dx = a.dx + (b.dx - a.dx) * f
  const dy = a.dy + (b.dy - a.dy) * f
  // Normalised media deltas → project pixels (media covers the frame by default).
  return { dx: dx * project.width, dy: dy * project.height }
}

/**
 * Draws a still/video frame into the content buffer honouring crop, fit mode,
 * transform (static + keyframed), flip, chroma key and mask.
 */
function drawMedia(
  ctx: CanvasRenderingContext2D,
  project: Project,
  clip: Clip,
  source: DrawableSource,
  localTime: number,
  cacheKey: string,
  keyMaxDimension: number,
) {
  const projW = project.width
  const projH = project.height
  let drawable: DrawableSource = source

  if (clip.chroma?.enabled) {
    // `drawableSize` inside the keyer reads videoWidth/naturalWidth correctly, so
    // this works for <video> and VideoFrame, not just bitmaps.
    const keyed = applyChromaKey(source, clip.chroma, cacheKey, {
      maxDimension: keyMaxDimension,
    })
    if (keyed) drawable = keyed
  }

  if (clip.mask?.enabled) {
    // A trajectory with applyTo 'mask' moves the matte over the media instead of
    // moving the media itself.
    let maskOffset = { dx: 0, dy: 0 }
    if (clip.motionTrack?.enabled && clip.motionTrack.applyTo === 'mask') {
      const px = motionOffsetAt(project, clip, localTime)
      maskOffset = { dx: px.dx / project.width, dy: px.dy / project.height }
    }
    const masked = applyClipMask(drawable, clip, cacheKey, maskOffset)
    if (masked) drawable = masked
  }

  const natural = drawableSize(drawable)
  if (!natural.w || !natural.h) return

  // Source crop (normalised) selects which pixels leave the medium.
  const crop = clip.crop
  const sx = crop ? Math.max(0, Math.min(1, crop.x)) * natural.w : 0
  const sy = crop ? Math.max(0, Math.min(1, crop.y)) * natural.h : 0
  const sw = crop ? Math.max(0.01, Math.min(1 - crop.x, crop.w)) * natural.w : natural.w
  const sh = crop ? Math.max(0.01, Math.min(1 - crop.y, crop.h)) * natural.h : natural.h

  const t = effectiveTransform(project, clip, localTime)

  // Fit: how the (cropped) medium maps into the project frame before user scaling.
  const fit = clip.fitMode ?? 'cover'
  let baseW: number
  let baseH: number
  if (fit === 'stretch') {
    baseW = projW
    baseH = projH
  } else {
    const factor =
      fit === 'contain' ? Math.min(projW / sw, projH / sh) : Math.max(projW / sw, projH / sh)
    baseW = sw * factor
    baseH = sh * factor
  }

  const dw = baseW * t.scale * (t.scaleX ?? 1)
  const dh = baseH * t.scale * (t.scaleY ?? 1)

  ctx.save()
  ctx.globalAlpha = Math.max(0, Math.min(1, t.opacity))
  ctx.translate(projW / 2 + t.x, projH / 2 + t.y)
  if (t.rotation) ctx.rotate((t.rotation * Math.PI) / 180)
  if (t.flipH || t.flipV) ctx.scale(t.flipH ? -1 : 1, t.flipV ? -1 : 1)
  ctx.drawImage(drawable as CanvasImageSource, sx, sy, sw, sh, -dw / 2, -dh / 2, dw, dh)
  ctx.restore()
}

/**
 * Source time of a video clip at clip-local time, honouring offset, speed and the
 * pinned source span (a trimmed clip freezes at the end of its own range rather
 * than continuing into footage it does not own).
 */
function videoSourceTime(project: Project, clip: Clip, localTime: number): number {
  return clipSourceSeconds(clip, localTime, findAsset(project, clip.assetId)?.duration)
}

/**
 * Cache-only frame lookup through the per-asset decoder. Returns undefined while
 * the decode is in flight (the caller falls back to the shared <video>), which is
 * what keeps the first paint after import from being blank.
 */
function videoFrameAt(
  assetId: string | undefined,
  sourceTime: number,
  exact = false,
): DecodedVideoFrame | undefined {
  const decoder = getVideoDecoder(assetId)
  if (!decoder) return undefined
  const info = decoder.getInfo()
  if (info && !info.decodable) return undefined
  return decoder.frameAt(sourceTime, exact)
}

/** Keeps a <video> element roughly in step with the timeline. */
function syncVideo(video: HTMLVideoElement, sourceTime: number, playing: boolean) {
  if (video.readyState < 2) return
  const target = Math.min(sourceTime, Math.max(0, (video.duration || 0) - 0.05))
  if (playing) {
    // Only correct when drift becomes visible; seeking every frame stutters badly.
    if (Math.abs(video.currentTime - target) > 0.34) video.currentTime = target
    if (video.paused) void video.play().catch(() => {})
  } else {
    if (!video.paused) video.pause()
    if (Math.abs(video.currentTime - target) > 0.04) video.currentTime = target
  }
}

/**
 * Seeks a <video> to an exact time and resolves when the frame is displayed.
 * Fallback path only — the per-asset decoder handles video whenever it is ready.
 * Every listener and timer is torn down on the way out, including on abort.
 */
function seekVideoExact(
  video: HTMLVideoElement,
  sourceTime: number,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve) => {
    if (video.readyState < 1 || signal?.aborted) {
      resolve()
      return
    }
    const target = Math.min(sourceTime, Math.max(0, (video.duration || 0) - 0.05))
    if (Math.abs(video.currentTime - target) < 0.001 && video.readyState >= 2) {
      resolve()
      return
    }

    let timer: ReturnType<typeof setTimeout> | null = null
    const done = () => {
      video.removeEventListener('seeked', done)
      signal?.removeEventListener('abort', done)
      if (timer !== null) clearTimeout(timer)
      timer = null
      resolve()
    }
    video.addEventListener('seeked', done)
    signal?.addEventListener('abort', done, { once: true })
    if (!video.paused) video.pause()
    video.currentTime = target
    // Safety valve — a decoder that never fires `seeked` must not hang an export.
    timer = setTimeout(done, 1500)
  })
}

/**
 * Awaits every asset the frame at `time` needs: decoded stills and exactly-seeked
 * video elements. Export calls this before each renderFrame; playback calls it
 * opportunistically around the playhead (prefetch).
 */
export async function prepareFrame(
  project: Project,
  time: number,
  options: { exact?: boolean; signal?: AbortSignal } = {},
): Promise<void> {
  const exact = options.exact ?? false
  const tasks: Promise<unknown>[] = []
  for (const clip of project.clips) {
    if (!clipIsActive(clip, time)) continue
    const local = time - clip.start
    // A GrabCut matte must be decoded before the frame renders — otherwise the
    // mask rasterises empty and the export (or first preview paint) drops the clip.
    if (clip.mask?.enabled && clip.mask.bitmapBlobId) {
      tasks.push(ensureMaskBitmap(clip.mask.bitmapBlobId))
    }
    if (clip.kind === 'sequence' || clip.kind === 'image') {
      const blobId = sequenceBlobAt(project, clip, local)
      if (blobId) tasks.push(ensureDecoded(blobId))
    } else if (clip.kind === 'video') {
      const sourceTime = videoSourceTime(project, clip, local)
      const decoder = getVideoDecoder(clip.assetId)
      if (decoder && decoder.getInfo()?.decodable !== false) {
        tasks.push(decoder.ensureFrame(sourceTime, exact, options.signal))
      } else {
        const video = assetRegistry.getVideo(clip.assetId)
        if (video) tasks.push(seekVideoExact(video, sourceTime, options.signal))
      }
    }
  }
  await Promise.all(tasks)
}

/** Fire-and-forget decode of the stills needed shortly after `time`. */
export function prefetchAround(project: Project, time: number, horizonSec = 1) {
  for (const clip of project.clips) {
    if (clip.kind !== 'sequence') continue
    const from = Math.max(clip.start, time)
    const to = Math.min(clip.start + clip.duration, time + horizonSec)
    if (from >= to) continue
    const step = 1 / ((clip.fps ?? 12) * (clip.speed ?? 1))
    for (let t = from; t < to; t += step) {
      const blobId = sequenceBlobAt(project, clip, t - clip.start)
      if (blobId) void ensureDecoded(blobId)
    }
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
  // Export keys at full resolution; preview keys a proxy so a 4K source does not
  // stall playback on getImageData.
  const keyMax = options.exact ? Infinity : PREVIEW_KEY_MAX_DIMENSION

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

  // Bottom-up: the last video track in the list is the base plate.
  for (const track of videoTracksBottomUp(project)) {
    if (!trackActive(project, track)) continue

    for (const clip of active) {
      if (clip.trackId !== track.id) continue
      const local = time - clip.start

      if (clip.kind === 'sequence' || clip.kind === 'image') {
        const { frame, frameKey } = resolveSequenceFrame(project, clip, local)
        // Chroma cache key = clip + concrete source frame; parameter changes are
        // detected inside applyChromaKey via the settings signature.
        if (frame) drawMedia(cctx, project, clip, frame, local, `${clip.id}:${frameKey}`, keyMax)
      } else if (clip.kind === 'video') {
        const sourceTime = videoSourceTime(project, clip, local)
        // Preferred path: the per-asset decoder, which lets two clips of the same
        // asset show different timestamps at once. Falls back to the shared
        // <video> element while the decoder is still warming up.
        const decoded = videoFrameAt(clip.assetId, sourceTime, options.exact ?? false)
        if (decoded) {
          drawMedia(
            cctx,
            project,
            clip,
            decoded.canvas,
            local,
            `${clip.id}:d${Math.round(decoded.timestamp * 1000)}`,
            keyMax,
          )
        } else {
          const video = assetRegistry.getVideo(clip.assetId)
          if (video) {
            if (!options.exact) syncVideo(video, sourceTime, playing)
            if (video.readyState >= 2) {
              // Keying a video re-reads pixels whenever the displayed frame changes:
              // the key advances with currentTime instead of freezing on frame one.
              const frameKey = `v${Math.round(video.currentTime * 1000)}`
              drawMedia(cctx, project, clip, video, local, `${clip.id}:${frameKey}`, keyMax)
            }
          }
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

/**
 * Resolves the pixels a visual clip shows at `localTime`, as a drawable — used by
 * the AI tools so background detection works for sequences, images AND video.
 */
export function resolveClipStill(
  project: Project,
  clip: Clip,
  localTime: number,
): DrawableFrame | null {
  if (clip.kind === 'sequence' || clip.kind === 'image') {
    return resolveSequenceFrame(project, clip, localTime).frame ?? null
  }
  if (clip.kind === 'video') {
    const video = assetRegistry.getVideo(clip.assetId)
    if (!video || video.readyState < 2 || !video.videoWidth) return null
    const snap = document.createElement('canvas')
    snap.width = video.videoWidth
    snap.height = video.videoHeight
    const sctx = snap.getContext('2d')
    if (!sctx) return null
    sctx.drawImage(video, 0, 0)
    return snap
  }
  return null
}

/** Pauses every <video> used by the project — called when playback stops. */
export function pauseAllVideos(project: Project) {
  for (const clip of project.clips) {
    if (clip.kind !== 'video') continue
    const v = assetRegistry.getVideo(clip.assetId)
    if (v && !v.paused) v.pause()
  }
}
