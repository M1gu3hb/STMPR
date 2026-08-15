/**
 * Chroma key (green screen removal) — a real implementation, not a mock.
 *
 * Keying happens in YCbCr: luma is discarded and the pixel's chroma distance to the
 * key colour drives alpha. That is what makes a shadowed green backdrop key out as
 * cleanly as a brightly lit one, which plain RGB distance cannot do.
 *
 * Stop-motion holds each photo for several display frames, so keyed results are
 * cached per (frame, settings). Without the cache we would re-key an identical
 * 1280x720 image dozens of times a second.
 */

import type { ChromaKey } from '../state/types.ts'
import type { DrawableFrame } from '../media/assetRegistry.ts'

const CACHE_LIMIT = 48

interface CacheEntry {
  canvas: HTMLCanvasElement
  key: string
}

const cache = new Map<string, CacheEntry>()

function chromaSignature(c: ChromaKey): string {
  return `${c.color}|${c.tolerance.toFixed(3)}|${c.softness.toFixed(3)}|${c.strength.toFixed(3)}`
}

function toYCbCr(r: number, g: number, b: number): [number, number, number] {
  return [
    0.299 * r + 0.587 * g + 0.114 * b,
    128 - 0.168736 * r - 0.331264 * g + 0.5 * b,
    128 + 0.5 * r - 0.418688 * g - 0.081312 * b,
  ]
}

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '')
  const full =
    h.length === 3
      ? h
          .split('')
          .map((c) => c + c)
          .join('')
      : h
  const n = parseInt(full, 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

/**
 * Returns a canvas holding `frame` with the key colour removed.
 * The returned canvas is owned by the cache — draw from it, do not mutate it.
 */
export function applyChromaKey(
  frame: DrawableFrame,
  chroma: ChromaKey,
  cacheKey: string,
): HTMLCanvasElement | null {
  const signature = chromaSignature(chroma)
  const cached = cache.get(cacheKey)
  if (cached && cached.key === signature) return cached.canvas

  const w = 'width' in frame ? frame.width : 0
  const h = 'height' in frame ? frame.height : 0
  if (!w || !h) return null

  const canvas = cached?.canvas ?? document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null

  ctx.clearRect(0, 0, w, h)
  ctx.drawImage(frame, 0, 0)

  let image: ImageData
  try {
    image = ctx.getImageData(0, 0, w, h)
  } catch {
    // Tainted canvas (cross-origin source) — fail open rather than break playback.
    return null
  }

  const data = image.data
  const [kr, kg, kb] = hexToRgb(chroma.color)
  const [, keyCb, keyCr] = toYCbCr(kr, kg, kb)

  // Map the 0..1 UI controls onto chroma-distance thresholds.
  const inner = 8 + chroma.tolerance * 92
  const outer = inner + 4 + chroma.softness * 90
  const strength = chroma.strength

  for (let i = 0; i < data.length; i += 4) {
    const r = data[i]
    const g = data[i + 1]
    const b = data[i + 2]

    const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b
    const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b
    const dist = Math.hypot(cb - keyCb, cr - keyCr)

    if (dist < outer) {
      // Smooth ramp between fully keyed and fully opaque.
      const t = dist <= inner ? 0 : (dist - inner) / (outer - inner)
      const alpha = t * t * (3 - 2 * t)
      const removed = 1 - alpha
      data[i + 3] = Math.round(data[i + 3] * (1 - removed * strength))

      // Spill suppression: pull the key hue out of surviving edge pixels so the
      // subject does not keep a green rim.
      if (alpha > 0 && alpha < 1) {
        const spill = (1 - alpha) * strength
        const avg = (r + b) / 2
        if (g > avg) data[i + 1] = Math.round(g - (g - avg) * spill)
      }
    }
  }

  ctx.putImageData(image, 0, 0)

  if (!cached) {
    if (cache.size >= CACHE_LIMIT) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) cache.delete(oldest)
    }
  }
  cache.set(cacheKey, { canvas, key: signature })
  return canvas
}

export function clearChromaCache() {
  cache.clear()
}

export const DEFAULT_CHROMA: ChromaKey = {
  enabled: false,
  color: '#00d13f',
  tolerance: 0.42,
  softness: 0.3,
  strength: 1,
}

export const CHROMA_SWATCHES = [
  { color: '#00d13f', label: 'Verde' },
  { color: '#0047ff', label: 'Azul' },
  { color: '#ffffff', label: 'Blanco' },
  { color: '#000000', label: 'Negro' },
]
