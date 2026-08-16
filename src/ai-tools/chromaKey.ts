/**
 * Chroma key (green/blue screen removal) — a real implementation, not a mock.
 *
 * Keying happens in YCbCr: luma is discarded and the pixel's chroma distance to the
 * key colour drives alpha. That is what makes a shadowed green backdrop key out as
 * cleanly as a brightly lit one, which plain RGB distance cannot do.
 *
 * The matte is then *shaped* — erode/dilate, edge blur, invert — before it is written
 * back, because a raw threshold leaves a hard, fringed cut on real footage.
 *
 * Two things this module gets right that the previous version did not:
 *
 *  1. **Dimensions come from `drawableSize`**, never `frame.width`. An
 *     `HTMLVideoElement` has a `.width` property (the HTML attribute) that is `0`
 *     unless somebody set it, so the old code silently returned `null` for video and
 *     the green stayed on screen.
 *  2. **Cache keys carry the source frame identity**, so keying a video advances
 *     with `currentTime` instead of freezing on frame one, and stale entries are
 *     dropped when an asset or clip goes away.
 *
 * Stop-motion holds each photo for several display frames, so keyed results are
 * cached per (frame, settings). Without the cache we would re-key an identical
 * 1280x720 image dozens of times a second.
 */

import type { ChromaKey } from '../state/types.ts'
import { drawableSize, proxySize, type DrawableSource } from '../media/drawable.ts'

/** Cached keyed canvases. Each entry owns one canvas that is reused in place. */
const CACHE_LIMIT = 48

/**
 * Preview keys at most this many pixels on the long edge. `getImageData` on a 4K
 * frame costs ~35 ms; at 960 px it costs ~2 ms, and the result is scaled back up by
 * `drawImage` anyway. Export passes `Infinity` to key at full resolution.
 */
export const PREVIEW_KEY_MAX_DIMENSION = 960

interface CacheEntry {
  canvas: HTMLCanvasElement
  key: string
  /** Insertion/use order for LRU eviction. */
  used: number
}

const cache = new Map<string, CacheEntry>()
let useCounter = 0

function chromaSignature(c: ChromaKey, maxDimension: number): string {
  return [
    c.color,
    c.tolerance.toFixed(3),
    c.softness.toFixed(3),
    c.strength.toFixed(3),
    (c.despill ?? 1).toFixed(3),
    (c.shrink ?? 0).toFixed(3),
    (c.edgeBlur ?? 0).toFixed(3),
    c.invert ? 'i' : '-',
    c.viewMatte ? 'm' : '-',
    Number.isFinite(maxDimension) ? String(maxDimension) : 'full',
  ].join('|')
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
  if (!Number.isFinite(n)) return [0, 0, 0]
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function chromaOf(r: number, g: number, b: number): [number, number] {
  return [
    128 - 0.168736 * r - 0.331264 * g + 0.5 * b,
    128 + 0.5 * r - 0.418688 * g - 0.081312 * b,
  ]
}

// --------------------------------------------------------------- matte filters

/**
 * Separable min (erode) or max (dilate) over the matte. Radius is in pixels of the
 * working image, so the visual amount stays consistent between proxy and full res
 * because the caller scales it by the working size.
 */
function morphology(matte: Float32Array, w: number, h: number, radius: number, dilate: boolean) {
  if (radius < 1) return
  const r = Math.min(32, Math.round(radius))
  const tmp = new Float32Array(matte.length)
  const pick = dilate ? Math.max : Math.min

  for (let y = 0; y < h; y++) {
    const row = y * w
    for (let x = 0; x < w; x++) {
      let acc = matte[row + x]
      const from = Math.max(0, x - r)
      const to = Math.min(w - 1, x + r)
      for (let k = from; k <= to; k++) acc = pick(acc, matte[row + k])
      tmp[row + x] = acc
    }
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      let acc = tmp[y * w + x]
      const from = Math.max(0, y - r)
      const to = Math.min(h - 1, y + r)
      for (let k = from; k <= to; k++) acc = pick(acc, tmp[k * w + x])
      matte[y * w + x] = acc
    }
  }
}

/** Separable box blur over the matte — softens the cut without touching colour. */
function blurMatte(matte: Float32Array, w: number, h: number, radius: number) {
  if (radius < 1) return
  const r = Math.min(32, Math.round(radius))
  const window = r * 2 + 1
  const tmp = new Float32Array(matte.length)

  for (let y = 0; y < h; y++) {
    const row = y * w
    let sum = 0
    for (let k = -r; k <= r; k++) sum += matte[row + Math.min(w - 1, Math.max(0, k))]
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum / window
      const out = matte[row + Math.min(w - 1, Math.max(0, x - r))]
      const inc = matte[row + Math.min(w - 1, Math.max(0, x + r + 1))]
      sum += inc - out
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0
    for (let k = -r; k <= r; k++) sum += tmp[Math.min(h - 1, Math.max(0, k)) * w + x]
    for (let y = 0; y < h; y++) {
      matte[y * w + x] = sum / window
      const out = tmp[Math.min(h - 1, Math.max(0, y - r)) * w + x]
      const inc = tmp[Math.min(h - 1, Math.max(0, y + r + 1)) * w + x]
      sum += inc - out
    }
  }
}

// --------------------------------------------------------------- public API

export interface ChromaOptions {
  /**
   * Longest edge to process at. Defaults to the preview proxy; export passes
   * `Infinity` so the delivered pixels are keyed at full resolution.
   */
  maxDimension?: number
}

/**
 * Returns a canvas holding `frame` with the key colour removed.
 * The returned canvas is owned by the cache — draw from it, do not mutate it.
 *
 * `cacheKey` must identify the *exact source frame*: for a sequence that is the
 * blob id, for a video the decoded frame's timestamp. A cache key that does not
 * change per frame is what freezes a keyed video on its first frame.
 */
export function applyChromaKey(
  frame: DrawableSource,
  chroma: ChromaKey,
  cacheKey: string,
  options: ChromaOptions = {},
): HTMLCanvasElement | null {
  const maxDimension = options.maxDimension ?? PREVIEW_KEY_MAX_DIMENSION
  const signature = chromaSignature(chroma, maxDimension)
  const cached = cache.get(cacheKey)
  if (cached && cached.key === signature) {
    cached.used = ++useCounter
    return cached.canvas
  }

  const natural = drawableSize(frame)
  if (!natural.w || !natural.h) return null
  const { w, h } = proxySize(natural, maxDimension)

  const canvas = cached?.canvas ?? document.createElement('canvas')
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w
    canvas.height = h
  }
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null

  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.globalAlpha = 1
  ctx.globalCompositeOperation = 'source-over'
  ctx.clearRect(0, 0, w, h)
  // Scaling here is what makes the proxy path work for any source size.
  ctx.drawImage(frame as CanvasImageSource, 0, 0, w, h)

  let image: ImageData
  try {
    image = ctx.getImageData(0, 0, w, h)
  } catch {
    // Tainted canvas (cross-origin source) — fail open rather than break playback.
    return null
  }

  const data = image.data
  const [kr, kg, kb] = hexToRgb(chroma.color)
  const [keyCb, keyCr] = chromaOf(kr, kg, kb)

  // Map the 0..1 UI controls onto chroma-distance thresholds.
  const inner = 8 + chroma.tolerance * 92
  const outer = inner + 4 + chroma.softness * 90
  const strength = Math.max(0, Math.min(1, chroma.strength))
  const despill = Math.max(0, Math.min(1, chroma.despill ?? 1))

  // ---- 1. build the alpha matte (1 = keep, 0 = remove) -------------------
  const pixels = w * h
  const matte = new Float32Array(pixels)
  for (let p = 0, i = 0; p < pixels; p++, i += 4) {
    const cb = 128 - 0.168736 * data[i] - 0.331264 * data[i + 1] + 0.5 * data[i + 2]
    const cr = 128 + 0.5 * data[i] - 0.418688 * data[i + 1] - 0.081312 * data[i + 2]
    const dist = Math.hypot(cb - keyCb, cr - keyCr)

    let keep: number
    if (dist <= inner) keep = 0
    else if (dist >= outer) keep = 1
    else {
      const t = (dist - inner) / (outer - inner)
      keep = t * t * (3 - 2 * t) // smoothstep
    }
    matte[p] = keep
  }

  // ---- 2. shape the matte ------------------------------------------------
  // Radii scale with the working size so proxy and full-res look the same.
  const unit = Math.max(w, h) / 480
  const shrink = chroma.shrink ?? 0
  if (shrink !== 0) {
    morphology(matte, w, h, Math.abs(shrink) * 6 * unit, shrink > 0)
  }
  const edgeBlur = chroma.edgeBlur ?? 0
  if (edgeBlur > 0) blurMatte(matte, w, h, edgeBlur * 8 * unit)

  if (chroma.invert) {
    for (let p = 0; p < pixels; p++) matte[p] = 1 - matte[p]
  }

  // ---- 3. write the result ----------------------------------------------
  if (chroma.viewMatte) {
    for (let p = 0, i = 0; p < pixels; p++, i += 4) {
      const v = Math.round(Math.max(0, Math.min(1, matte[p])) * 255)
      data[i] = v
      data[i + 1] = v
      data[i + 2] = v
      data[i + 3] = 255
    }
  } else {
    for (let p = 0, i = 0; p < pixels; p++, i += 4) {
      const keep = Math.max(0, Math.min(1, matte[p]))
      // `strength` blends between "remove nothing" and "remove fully".
      data[i + 3] = Math.round(data[i + 3] * (1 - (1 - keep) * strength))

      // Spill suppression: pull the key hue out of surviving edge pixels so the
      // subject does not keep a coloured rim. Only edge pixels need it.
      if (despill > 0 && keep > 0 && keep < 1) {
        const amount = (1 - keep) * despill
        const r = data[i]
        const g = data[i + 1]
        const b = data[i + 2]
        if (kg >= kr && kg >= kb) {
          const avg = (r + b) / 2
          if (g > avg) data[i + 1] = Math.round(g - (g - avg) * amount)
        } else if (kb >= kr && kb >= kg) {
          const avg = (r + g) / 2
          if (b > avg) data[i + 2] = Math.round(b - (b - avg) * amount)
        } else {
          const avg = (g + b) / 2
          if (r > avg) data[i] = Math.round(r - (r - avg) * amount)
        }
      }
    }
  }

  ctx.putImageData(image, 0, 0)

  if (!cached && cache.size >= CACHE_LIMIT) evictOldest()
  cache.set(cacheKey, { canvas, key: signature, used: ++useCounter })
  return canvas
}

function evictOldest() {
  let oldestKey: string | null = null
  let oldestUse = Infinity
  for (const [key, entry] of cache) {
    if (entry.used < oldestUse) {
      oldestUse = entry.used
      oldestKey = key
    }
  }
  if (oldestKey !== null) releaseEntry(oldestKey)
}

function releaseEntry(key: string) {
  const entry = cache.get(key)
  if (!entry) return
  // Release the backing store: a detached 1080p canvas is ~8 MiB.
  entry.canvas.width = 0
  entry.canvas.height = 0
  cache.delete(key)
}

export function clearChromaCache() {
  for (const key of [...cache.keys()]) releaseEntry(key)
}

/**
 * Drops every cached matte whose key starts with `prefix`. Cache keys are
 * `${clipId}:${frameKey}`, so passing a clip id clears exactly that clip — called
 * when a clip or its asset is removed so canvases are not leaked.
 */
export function dropChromaCache(prefix: string) {
  for (const key of [...cache.keys()]) {
    if (key.startsWith(prefix)) releaseEntry(key)
  }
}

/** Cache occupancy, for the memory budget panel and tests. */
export function chromaCacheStats(): { entries: number; bytes: number } {
  let bytes = 0
  for (const entry of cache.values()) bytes += entry.canvas.width * entry.canvas.height * 4
  return { entries: cache.size, bytes }
}

export const DEFAULT_CHROMA: ChromaKey = {
  enabled: false,
  color: '#00d13f',
  tolerance: 0.42,
  softness: 0.3,
  strength: 1,
  despill: 1,
  shrink: 0,
  edgeBlur: 0,
  invert: false,
  viewMatte: false,
}

export const CHROMA_SWATCHES = [
  { color: '#00d13f', label: 'Verde' },
  { color: '#0047ff', label: 'Azul' },
  { color: '#ffffff', label: 'Blanco' },
  { color: '#000000', label: 'Negro' },
]
