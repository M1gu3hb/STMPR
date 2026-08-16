/**
 * Non-destructive clip masks.
 *
 * A mask is a list of vector shapes (rect / ellipse / polygon / brush strokes, each
 * optionally subtractive) plus an optional rasterised matte (e.g. produced by
 * GrabCut) stored as a PNG blob. Shapes live in normalised media coordinates so the
 * same mask fits the preview proxy and the full-resolution export.
 *
 * Rendering: shapes are rasterised into an alpha matte, shaped (expand/contract,
 * feather, invert) and multiplied into the media's alpha channel. Results are
 * cached per (source frame, mask signature) exactly like the chroma keyer.
 */

import type { Clip, ClipMask, MaskShape } from '../state/types.ts'
import { drawableSize, type DrawableSource } from '../media/drawable.ts'

const CACHE_LIMIT = 32

interface CacheEntry {
  canvas: HTMLCanvasElement
  key: string
  used: number
}

const cache = new Map<string, CacheEntry>()
let useCounter = 0

/** Decoded GrabCut mattes by blobId — small greyscale images, decoded once. */
const bitmapCache = new Map<string, ImageBitmap | null>()
const bitmapPending = new Set<string>()

/** Called by the persistence layer to resolve matte blobs. */
let maskBlobResolver: ((blobId: string) => Promise<Blob | null>) | null = null

export function setMaskBlobResolver(resolver: (blobId: string) => Promise<Blob | null>) {
  maskBlobResolver = resolver
}

function requestBitmap(blobId: string) {
  if (bitmapCache.has(blobId) || bitmapPending.has(blobId) || !maskBlobResolver) return
  bitmapPending.add(blobId)
  void maskBlobResolver(blobId)
    .then(async (blob) => {
      bitmapCache.set(blobId, blob ? await createImageBitmap(blob) : null)
    })
    .catch(() => bitmapCache.set(blobId, null))
    .finally(() => bitmapPending.delete(blobId))
}

/** Awaitable version used by export so the matte is guaranteed present. */
export async function ensureMaskBitmap(blobId: string): Promise<ImageBitmap | null> {
  const hit = bitmapCache.get(blobId)
  if (hit !== undefined) return hit
  if (!maskBlobResolver) return null
  try {
    const blob = await maskBlobResolver(blobId)
    const bitmap = blob ? await createImageBitmap(blob) : null
    bitmapCache.set(blobId, bitmap)
    return bitmap
  } catch {
    bitmapCache.set(blobId, null)
    return null
  }
}

function maskSignature(mask: ClipMask, offset: { dx: number; dy: number }): string {
  return JSON.stringify([
    mask.shapes,
    mask.bitmapBlobId,
    // The decode state matters: a matte rasterised before its bitmap decoded is
    // EMPTY, and caching it under the same signature would freeze that emptiness
    // forever. When the bitmap lands the signature changes and the cache misses.
    mask.bitmapBlobId ? (bitmapCache.get(mask.bitmapBlobId) ? 'dec' : 'pend') : 'none',
    mask.feather,
    mask.expand,
    mask.invert,
    mask.viewMatte ?? false,
    // Quantised so a slowly-drifting trajectory does not defeat the cache.
    Math.round(offset.dx * 2000),
    Math.round(offset.dy * 2000),
  ])
}

function drawShape(ctx: CanvasRenderingContext2D, shape: MaskShape, w: number, h: number) {
  ctx.globalCompositeOperation = shape.erase ? 'destination-out' : 'source-over'
  ctx.fillStyle = '#fff'
  ctx.strokeStyle = '#fff'

  if (shape.kind === 'rect') {
    ctx.fillRect((shape.x ?? 0) * w, (shape.y ?? 0) * h, (shape.w ?? 0) * w, (shape.h ?? 0) * h)
    return
  }
  if (shape.kind === 'ellipse') {
    const cx = ((shape.x ?? 0) + (shape.w ?? 0) / 2) * w
    const cy = ((shape.y ?? 0) + (shape.h ?? 0) / 2) * h
    ctx.beginPath()
    ctx.ellipse(cx, cy, Math.abs(((shape.w ?? 0) / 2) * w), Math.abs(((shape.h ?? 0) / 2) * h), 0, 0, Math.PI * 2)
    ctx.fill()
    return
  }
  const pts = shape.points ?? []
  if (shape.kind === 'polygon') {
    if (pts.length < 6) return
    ctx.beginPath()
    ctx.moveTo(pts[0] * w, pts[1] * h)
    for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i] * w, pts[i + 1] * h)
    ctx.closePath()
    ctx.fill()
    return
  }
  // brush: a stroked polyline with round caps, radius relative to the largest side.
  if (pts.length < 2) return
  const radius = Math.max(1, (shape.radius ?? 0.03) * Math.max(w, h))
  ctx.lineWidth = radius * 2
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.beginPath()
  ctx.moveTo(pts[0] * w, pts[1] * h)
  if (pts.length === 2) ctx.lineTo(pts[0] * w + 0.01, pts[1] * h)
  for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i] * w, pts[i + 1] * h)
  ctx.stroke()
}

/** Rasterises the matte (white = keep) at `w`×`h`, shifted by a motion offset. */
export function rasteriseMask(
  mask: ClipMask,
  w: number,
  h: number,
  offset: { dx: number; dy: number } = { dx: 0, dy: 0 },
): HTMLCanvasElement {
  const matte = document.createElement('canvas')
  matte.width = w
  matte.height = h
  const ctx = matte.getContext('2d')!

  // A tracking trajectory can drive the whole matte (applyTo: 'mask').
  ctx.save()
  ctx.translate(offset.dx * w, offset.dy * h)

  const bitmap = mask.bitmapBlobId ? bitmapCache.get(mask.bitmapBlobId) : undefined
  if (mask.bitmapBlobId && bitmap === undefined) requestBitmap(mask.bitmapBlobId)
  if (bitmap) ctx.drawImage(bitmap, 0, 0, w, h)

  for (const shape of mask.shapes) drawShape(ctx, shape, w, h)
  ctx.restore()
  ctx.globalCompositeOperation = 'source-over'

  // Expand/contract via blur + threshold: cheap, resolution-independent morphology.
  const expand = mask.expand ?? 0
  if (expand !== 0) {
    const amount = Math.abs(expand) * 0.02 * Math.max(w, h)
    const tmp = document.createElement('canvas')
    tmp.width = w
    tmp.height = h
    const tctx = tmp.getContext('2d')!
    tctx.filter = `blur(${amount.toFixed(1)}px)`
    tctx.drawImage(matte, 0, 0)
    const image = tctx.getImageData(0, 0, w, h)
    const d = image.data
    // Dilate keeps anything the blur touched; erode keeps only solid centres.
    const threshold = expand > 0 ? 16 : 239
    for (let i = 0; i < d.length; i += 4) {
      const v = d[i + 3] > threshold ? 255 : 0
      d[i] = v
      d[i + 1] = v
      d[i + 2] = v
      d[i + 3] = v
    }
    tctx.putImageData(image, 0, 0)
    ctx.clearRect(0, 0, w, h)
    ctx.drawImage(tmp, 0, 0)
  }

  if ((mask.feather ?? 0) > 0) {
    const amount = mask.feather * 0.03 * Math.max(w, h)
    const tmp = document.createElement('canvas')
    tmp.width = w
    tmp.height = h
    const tctx = tmp.getContext('2d')!
    tctx.filter = `blur(${amount.toFixed(1)}px)`
    tctx.drawImage(matte, 0, 0)
    ctx.clearRect(0, 0, w, h)
    ctx.drawImage(tmp, 0, 0)
  }

  if (mask.invert) {
    ctx.globalCompositeOperation = 'source-over'
    const image = ctx.getImageData(0, 0, w, h)
    const d = image.data
    for (let i = 0; i < d.length; i += 4) {
      d[i] = 255
      d[i + 1] = 255
      d[i + 2] = 255
      d[i + 3] = 255 - d[i + 3]
    }
    ctx.putImageData(image, 0, 0)
  }

  return matte
}

/**
 * Returns a canvas holding `source` with the clip's mask applied (or the matte
 * itself in viewMatte mode). Cached per (source frame, mask signature).
 */
export function applyClipMask(
  source: DrawableSource,
  clip: Clip,
  cacheKey: string,
  offset: { dx: number; dy: number } = { dx: 0, dy: 0 },
): HTMLCanvasElement | null {
  const mask = clip.mask
  if (!mask?.enabled) return null
  const signature = maskSignature(mask, offset)
  const fullKey = `mask:${cacheKey}`

  const cached = cache.get(fullKey)
  if (cached && cached.key === signature) {
    cached.used = ++useCounter
    return cached.canvas
  }

  const { w, h } = drawableSize(source)
  if (!w || !h) return null

  const canvas = cached?.canvas ?? document.createElement('canvas')
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w
    canvas.height = h
  }
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  const matte = rasteriseMask(mask, w, h, offset)

  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.globalAlpha = 1
  ctx.globalCompositeOperation = 'source-over'
  ctx.clearRect(0, 0, w, h)

  if (mask.viewMatte) {
    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, w, h)
    ctx.drawImage(matte, 0, 0)
  } else {
    ctx.drawImage(source as CanvasImageSource, 0, 0, w, h)
    ctx.globalCompositeOperation = 'destination-in'
    ctx.drawImage(matte, 0, 0)
    ctx.globalCompositeOperation = 'source-over'
  }

  if (!cached && cache.size >= CACHE_LIMIT) {
    let oldestKey: string | null = null
    let oldestUse = Infinity
    for (const [key, entry] of cache) {
      if (entry.used < oldestUse) {
        oldestUse = entry.used
        oldestKey = key
      }
    }
    if (oldestKey !== null) {
      const victim = cache.get(oldestKey)!
      victim.canvas.width = 0
      victim.canvas.height = 0
      cache.delete(oldestKey)
    }
  }
  cache.set(fullKey, { canvas, key: signature, used: ++useCounter })
  return canvas
}

export function clearMaskCache() {
  for (const entry of cache.values()) {
    entry.canvas.width = 0
    entry.canvas.height = 0
  }
  cache.clear()
}
