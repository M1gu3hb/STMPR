/**
 * Background removal.
 *
 * What this does, and only this: it samples the frame border to find the dominant
 * background colour and hands it to the chroma keyer.
 *
 * For the flat, evenly-lit backdrops most stop-motion setups use — a sheet of card, a
 * green screen, a white wall — that removes the background for real. For a cluttered
 * background it will not, and the UI says so rather than pretending.
 *
 * There is no model-backed segmentation here. A `segmentSubject` placeholder used to
 * sit at the bottom of this file throwing "not connected yet"; it was removed rather
 * than left as a seam nobody could use.
 */

import type { DrawableFrame } from '../media/assetRegistry.ts'
import type { ChromaKey } from '../state/types.ts'

export interface DetectedBackground {
  color: string
  tolerance: number
  /** 0..1 — how uniform the sampled border was. Low means a busy background. */
  confidence: number
}

function toHex(r: number, g: number, b: number): string {
  return `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`
}

/**
 * Samples the border of a frame and returns the dominant colour there.
 * The border is used because the subject is essentially always centred.
 */
export function detectBackgroundColor(frame: DrawableFrame): DetectedBackground | null {
  const w = 'naturalWidth' in frame ? frame.naturalWidth || frame.width : frame.width
  const h = 'naturalHeight' in frame ? frame.naturalHeight || frame.height : frame.height
  if (!w || !h) return null

  // Work at low resolution: the dominant colour does not need full detail.
  const sw = 160
  const sh = Math.max(1, Math.round((h / w) * sw))
  const canvas = document.createElement('canvas')
  canvas.width = sw
  canvas.height = sh
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  ctx.drawImage(frame, 0, 0, sw, sh)

  let data: Uint8ClampedArray
  try {
    data = ctx.getImageData(0, 0, sw, sh).data
  } catch {
    return null
  }

  // Coarse 3D colour histogram over border pixels only.
  const BINS = 8
  const counts = new Map<number, { n: number; r: number; g: number; b: number }>()
  const margin = Math.max(2, Math.round(sw * 0.06))

  let total = 0
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const isBorder = x < margin || x >= sw - margin || y < margin || y >= sh - margin
      if (!isBorder) continue
      const i = (y * sw + x) * 4
      const r = data[i]
      const g = data[i + 1]
      const b = data[i + 2]
      const key =
        (Math.floor((r / 256) * BINS) << 8) |
        (Math.floor((g / 256) * BINS) << 4) |
        Math.floor((b / 256) * BINS)
      const bucket = counts.get(key) ?? { n: 0, r: 0, g: 0, b: 0 }
      bucket.n++
      bucket.r += r
      bucket.g += g
      bucket.b += b
      counts.set(key, bucket)
      total++
    }
  }

  if (total === 0) return null

  let best = { n: 0, r: 0, g: 0, b: 0 }
  for (const bucket of counts.values()) {
    if (bucket.n > best.n) best = bucket
  }
  if (best.n === 0) return null

  const confidence = best.n / total
  return {
    color: toHex(best.r / best.n, best.g / best.n, best.b / best.n),
    // A less uniform border needs a wider tolerance to key out at all.
    tolerance: Math.min(0.75, 0.3 + (1 - confidence) * 0.4),
    confidence,
  }
}

/** Chroma settings that remove the detected background. */
export function chromaFromDetection(detected: DetectedBackground, current: ChromaKey): ChromaKey {
  return {
    ...current,
    enabled: true,
    color: detected.color,
    tolerance: detected.tolerance,
    softness: 0.32,
    strength: 1,
  }
}

