/**
 * GrabCut segmentation (OpenCV.js, fully local).
 *
 * The user draws a rectangle around the subject; `cv.grabCut` estimates the
 * foreground, optional refine strokes mark definite foreground/background, and
 * the result becomes a PNG alpha matte stored as a blob — the clip's mask simply
 * references it (`mask.bitmapBlobId`), so it survives save/load/`.stmpr` like any
 * other medium.
 *
 * Work runs on a ≤480 px proxy in iteration chunks with cancellation between
 * them; every cv.Mat is released in `finally`.
 */

import { loadOpenCV, type Cv, type CvMat } from './opencv.ts'
import type { DrawableSource } from '../media/drawable.ts'
import { drawableSize } from '../media/drawable.ts'

const PROXY_MAX = 480

export interface GrabCutStroke {
  /** Normalised polyline over the media frame. */
  points: number[]
  radius: number
  kind: 'fg' | 'bg'
}

export interface GrabCutRequest {
  source: DrawableSource
  /** Normalised subject rectangle. */
  rect: { x: number; y: number; w: number; h: number }
  strokes: GrabCutStroke[]
  iterations?: number
  onProgress?: (fraction: number) => void
  signal?: AbortSignal
}

export interface GrabCutResult {
  /** PNG blob: white/opaque = keep, transparent = remove. Media-sized. */
  blob: Blob
  width: number
  height: number
}

function yieldToUi(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/** Runs GrabCut and returns the matte as a PNG blob. Throws on cancel. */
export async function runGrabCut(request: GrabCutRequest): Promise<GrabCutResult> {
  const cv = await loadOpenCV()
  const { source, rect, strokes, onProgress, signal } = request
  const iterations = Math.max(1, request.iterations ?? 4)

  const natural = drawableSize(source)
  if (!natural.w || !natural.h) throw new Error('El clip no tiene píxeles que segmentar.')

  const scale = Math.min(1, PROXY_MAX / Math.max(natural.w, natural.h))
  const w = Math.max(2, Math.round(natural.w * scale))
  const h = Math.max(2, Math.round(natural.h * scale))

  const sampler = document.createElement('canvas')
  sampler.width = w
  sampler.height = h
  const sctx = sampler.getContext('2d', { willReadFrequently: true })
  if (!sctx) throw new Error('No se pudo preparar el lienzo de segmentación.')
  sctx.drawImage(source as CanvasImageSource, 0, 0, w, h)
  const imageData = sctx.getImageData(0, 0, w, h)

  let rgba: CvMat | null = null
  let rgb: CvMat | null = null
  let mask: CvMat | null = null
  let bgd: CvMat | null = null
  let fgd: CvMat | null = null
  let kernel: CvMat | null = null
  let cleaned: CvMat | null = null

  try {
    rgba = cv.matFromImageData(imageData)
    rgb = new cv.Mat()
    cv.cvtColor(rgba, rgb, cv.COLOR_RGBA2RGB)

    mask = cv.Mat.zeros(h, w, cv.CV_8UC1)
    bgd = new cv.Mat()
    fgd = new cv.Mat()

    const rx = Math.max(0, Math.round(rect.x * w))
    const ry = Math.max(0, Math.round(rect.y * h))
    const rw = Math.min(w - rx - 1, Math.max(2, Math.round(rect.w * w)))
    const rh = Math.min(h - ry - 1, Math.max(2, Math.round(rect.h * h)))
    if (rw < 2 || rh < 2) throw new Error('El rectángulo de segmentación es demasiado pequeño.')
    const cvRect = new cv.Rect(rx, ry, rw, rh)

    // Iterate in chunks so progress is honest and cancel actually cancels.
    for (let i = 0; i < iterations; i++) {
      if (signal?.aborted) throw new Error('Segmentación cancelada.')
      cv.grabCut(rgb, mask, cvRect, bgd, fgd, 1, i === 0 ? cv.GC_INIT_WITH_RECT : cv.GC_INIT_WITH_MASK)
      onProgress?.((i + 1) / (iterations + (strokes.length > 0 ? 2 : 0)))
      await yieldToUi()
    }

    // Refine strokes: paint definite labels into the mask and re-run.
    if (strokes.length > 0) {
      if (signal?.aborted) throw new Error('Segmentación cancelada.')
      paintStrokes(cv, mask, strokes, w, h)
      cv.grabCut(rgb, mask, cvRect, bgd, fgd, 2, cv.GC_INIT_WITH_MASK)
      onProgress?.(0.9)
      await yieldToUi()
    }

    // Morphological open+close removes speckles from the matte.
    kernel = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(3, 3))
    cleaned = new cv.Mat()
    cv.morphologyEx(mask, cleaned, cv.MORPH_OPEN, kernel)
    cv.morphologyEx(cleaned, cleaned, cv.MORPH_CLOSE, kernel)

    // FGD | PR_FGD → opaque white; everything else transparent.
    const out = document.createElement('canvas')
    out.width = natural.w
    out.height = natural.h
    const small = document.createElement('canvas')
    small.width = w
    small.height = h
    const smallCtx = small.getContext('2d')!
    const outImage = smallCtx.createImageData(w, h)
    for (let p = 0; p < w * h; p++) {
      const label = cleaned.data[p]
      const keep = label === cv.GC_FGD || label === cv.GC_PR_FGD
      outImage.data[p * 4] = 255
      outImage.data[p * 4 + 1] = 255
      outImage.data[p * 4 + 2] = 255
      outImage.data[p * 4 + 3] = keep ? 255 : 0
    }
    smallCtx.putImageData(outImage, 0, 0)

    const octx = out.getContext('2d')!
    octx.imageSmoothingEnabled = true
    octx.drawImage(small, 0, 0, natural.w, natural.h)

    onProgress?.(1)
    const blob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, 'image/png'))
    if (!blob) throw new Error('No se pudo codificar la máscara.')
    return { blob, width: natural.w, height: natural.h }
  } finally {
    rgba?.delete()
    rgb?.delete()
    mask?.delete()
    bgd?.delete()
    fgd?.delete()
    kernel?.delete()
    cleaned?.delete()
  }
}

function paintStrokes(cv: Cv, mask: CvMat, strokes: GrabCutStroke[], w: number, h: number) {
  for (const stroke of strokes) {
    const label = stroke.kind === 'fg' ? cv.GC_FGD : cv.GC_BGD
    const radius = Math.max(1, Math.round(stroke.radius * Math.max(w, h)))
    for (let i = 0; i + 1 < stroke.points.length; i += 2) {
      const cx = Math.round(stroke.points[i] * w)
      const cy = Math.round(stroke.points[i + 1] * h)
      for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) {
          if (dx * dx + dy * dy > radius * radius) continue
          const x = cx + dx
          const y = cy + dy
          if (x < 0 || y < 0 || x >= w || y >= h) continue
          mask.ucharPtr(y, x)[0] = label
        }
      }
    }
  }
}
