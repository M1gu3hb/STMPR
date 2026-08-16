/**
 * Runtime store for decoded media, kept deliberately outside React state.
 *
 * Three layers:
 *  - `blobStore` — original Blobs by id, in memory. Persistence (Dexie) mirrors them
 *    and installs a resolver so blobs evicted from memory can be reloaded on demand.
 *  - decoded-frame cache — ImageBitmaps by blobId under a byte budget (not a count:
 *    a 1920×1080 bitmap costs ~8 MiB, so counting entries lies about memory). Least
 *    recently used entries are evicted and closed.
 *  - providers/video/audio — procedural demo sequences, <video> elements, AudioBuffers.
 *
 * Decoding is asynchronous; `getDecoded` is the sync fast path used by the compositor
 * and kicks off a decode when it misses, while `ensureDecoded` is the awaitable path
 * used by export and prefetch. Decode listeners let the preview repaint on arrival.
 */

export type DrawableFrame = ImageBitmap | HTMLCanvasElement | HTMLImageElement

/** Cap decode size — previews and 1080p exports never need 4000px camera originals. */
const MAX_DECODE_DIMENSION = 2048

/** Decoded-frame budget in bytes (~24 full-HD frames). */
let decodeBudget = 192 * 1024 * 1024

// ------------------------------------------------------------------ blobs

interface BlobEntry {
  blob: Blob
  used: number
}

const blobs = new Map<string, BlobEntry>()
let blobBytes = 0
let blobUseCounter = 0

/** In-memory blob budget. Anything beyond it reloads from IndexedDB on demand. */
let blobBudget = 256 * 1024 * 1024

/** Installed by the persistence layer; loads a blob that is no longer in memory. */
let blobResolver: ((blobId: string) => Promise<Blob | null>) | null = null

/**
 * Blob ids that must never be evicted because their IndexedDB write has not
 * committed (or failed) — evicting those would lose the only copy of the bytes.
 * Installed by the media queue.
 */
let blobPinProvider: (() => Iterable<string>) | null = null

export function setBlobPinProvider(provider: (() => Iterable<string>) | null) {
  blobPinProvider = provider
}

function evictBlobsIfNeeded() {
  if (blobBytes <= blobBudget) return
  const pinned = new Set(blobPinProvider ? [...blobPinProvider()] : [])
  const entries = [...blobs.entries()]
    .filter(([id]) => !pinned.has(id))
    .sort((a, b) => a[1].used - b[1].used)
  for (const [blobId, entry] of entries) {
    if (blobBytes <= blobBudget * 0.85) break
    blobs.delete(blobId)
    blobBytes -= entry.blob.size
  }
}

export const blobStore = {
  put(blobId: string, blob: Blob) {
    const previous = blobs.get(blobId)
    if (previous) blobBytes -= previous.blob.size
    blobs.set(blobId, { blob, used: ++blobUseCounter })
    blobBytes += blob.size
    evictBlobsIfNeeded()
  },
  get(blobId: string): Blob | undefined {
    const entry = blobs.get(blobId)
    if (!entry) return undefined
    entry.used = ++blobUseCounter
    return entry.blob
  },
  has(blobId: string): boolean {
    return blobs.has(blobId)
  },
  delete(blobId: string) {
    const entry = blobs.get(blobId)
    if (!entry) return
    blobBytes -= entry.blob.size
    blobs.delete(blobId)
  },
  setResolver(resolver: (blobId: string) => Promise<Blob | null>) {
    blobResolver = resolver
  },
  async resolve(blobId: string): Promise<Blob | null> {
    const inMemory = blobs.get(blobId)
    if (inMemory) {
      inMemory.used = ++blobUseCounter
      return inMemory.blob
    }
    if (!blobResolver) return null
    const loaded = await blobResolver(blobId)
    if (loaded) {
      blobs.set(blobId, { blob: loaded, used: ++blobUseCounter })
      blobBytes += loaded.size
      evictBlobsIfNeeded()
    }
    return loaded
  },
  /** Memory accounting for the status panel and tests. */
  stats(): { bytes: number; budget: number; entries: number } {
    return { bytes: blobBytes, budget: blobBudget, entries: blobs.size }
  },
  setBudget(bytes: number) {
    blobBudget = Math.max(32 * 1024 * 1024, bytes)
    evictBlobsIfNeeded()
  },
}

// ------------------------------------------------------------------ decoded frames

interface DecodedEntry {
  frame: ImageBitmap
  bytes: number
  /** Monotonic use counter — higher = more recently used. */
  used: number
}

const decoded = new Map<string, DecodedEntry>()
const pendingDecodes = new Map<string, Promise<DrawableFrame | null>>()
let decodedBytes = 0
let useCounter = 0

type DecodeListener = () => void
const decodeListeners = new Set<DecodeListener>()

/** Subscribe to "a frame finished decoding" — the preview uses this to repaint. */
export function onFrameDecoded(listener: DecodeListener): () => void {
  decodeListeners.add(listener)
  return () => {
    decodeListeners.delete(listener)
  }
}

function notifyDecoded() {
  decodeListeners.forEach((l) => l())
}

function evictIfNeeded() {
  if (decodedBytes <= decodeBudget) return
  const entries = [...decoded.entries()].sort((a, b) => a[1].used - b[1].used)
  for (const [blobId, entry] of entries) {
    if (decodedBytes <= decodeBudget * 0.85) break
    decoded.delete(blobId)
    decodedBytes -= entry.bytes
    entry.frame.close()
  }
}

async function decodeBlob(blobId: string): Promise<DrawableFrame | null> {
  const blob = await blobStore.resolve(blobId)
  if (!blob) return null
  try {
    let bitmap = await createImageBitmap(blob)
    const largest = Math.max(bitmap.width, bitmap.height)
    if (largest > MAX_DECODE_DIMENSION) {
      const scale = MAX_DECODE_DIMENSION / largest
      const resized = await createImageBitmap(bitmap, {
        resizeWidth: Math.round(bitmap.width * scale),
        resizeHeight: Math.round(bitmap.height * scale),
      })
      bitmap.close()
      bitmap = resized
    }
    const bytes = bitmap.width * bitmap.height * 4
    const previous = decoded.get(blobId)
    if (previous) {
      decodedBytes -= previous.bytes
      previous.frame.close()
    }
    decoded.set(blobId, { frame: bitmap, bytes, used: ++useCounter })
    decodedBytes += bytes
    evictIfNeeded()
    return bitmap
  } catch {
    return null
  }
}

/**
 * Awaitable decode — used by export ("prepare the exact frame, then compose") and by
 * playhead prefetch. Concurrent callers share one in-flight decode.
 */
export function ensureDecoded(blobId: string): Promise<DrawableFrame | null> {
  const hit = decoded.get(blobId)
  if (hit) {
    hit.used = ++useCounter
    return Promise.resolve(hit.frame)
  }
  const pending = pendingDecodes.get(blobId)
  if (pending) return pending

  const task = decodeBlob(blobId).then((frame) => {
    pendingDecodes.delete(blobId)
    if (frame) notifyDecoded()
    return frame
  })
  pendingDecodes.set(blobId, task)
  return task
}

/**
 * Sync lookup for the render path. A miss returns undefined immediately and starts
 * the decode in the background; the decode listener repaints when it lands.
 */
export function getDecoded(blobId: string): DrawableFrame | undefined {
  const hit = decoded.get(blobId)
  if (hit) {
    hit.used = ++useCounter
    return hit.frame
  }
  if (!pendingDecodes.has(blobId)) void ensureDecoded(blobId)
  return undefined
}

export function isDecoded(blobId: string): boolean {
  return decoded.has(blobId)
}

/** Approximate decoded-cache usage, for the dev/status indicator. */
export function decodeCacheStats(): { bytes: number; budget: number; entries: number } {
  return { bytes: decodedBytes, budget: decodeBudget, entries: decoded.size }
}

export function setDecodeBudget(bytes: number) {
  decodeBudget = Math.max(32 * 1024 * 1024, bytes)
  evictIfNeeded()
}

export function dropDecoded(blobId: string) {
  const entry = decoded.get(blobId)
  if (!entry) return
  decoded.delete(blobId)
  decodedBytes -= entry.bytes
  entry.frame.close()
}

// ------------------------------------------------------------------ providers / av

/**
 * A sequence whose frames are drawn on demand instead of being held in memory —
 * the built-in demo scenes use this. A small pool of reusable canvases keeps
 * playback smooth at a fixed memory cost.
 */
export interface FrameProvider {
  frameCount: number
  width: number
  height: number
  render: (index: number, target: HTMLCanvasElement) => void
}

const PROVIDER_LRU = 6

interface RegistryEntry {
  provider?: FrameProvider
  cache?: { index: number; canvas: HTMLCanvasElement }[]
  video?: HTMLVideoElement
  audio?: AudioBuffer
  /** Normalised 0..1 peaks, used to draw waveforms on the timeline. */
  peaks?: Float32Array
  objectUrls?: string[]
}

const entries = new Map<string, RegistryEntry>()

function entry(id: string): RegistryEntry {
  let e = entries.get(id)
  if (!e) {
    e = {}
    entries.set(id, e)
  }
  return e
}

export const assetRegistry = {
  setProvider(id: string, provider: FrameProvider) {
    const e = entry(id)
    e.provider = provider
    e.cache = []
  },

  hasProvider(id: string | undefined): boolean {
    return id ? Boolean(entries.get(id)?.provider) : false
  },

  /** Frame count of a provider-based sequence (frames[] assets derive from ticks). */
  providerFrameCount(id: string | undefined): number {
    if (!id) return 0
    return entries.get(id)?.provider?.frameCount ?? 0
  },

  /** Returns the provider frame at `index`, clamped, via a small recycling pool. */
  getProviderFrame(id: string | undefined, index: number): DrawableFrame | undefined {
    if (!id) return undefined
    const e = entries.get(id)
    const provider = e?.provider
    if (!e || !provider) return undefined

    const i = Math.max(0, Math.min(provider.frameCount - 1, Math.floor(index)))
    const cache = (e.cache ??= [])

    const hitAt = cache.findIndex((c) => c.index === i)
    if (hitAt >= 0) {
      const [hit] = cache.splice(hitAt, 1)
      cache.push(hit)
      return hit.canvas
    }

    let canvas: HTMLCanvasElement
    if (cache.length >= PROVIDER_LRU) {
      canvas = cache.shift()!.canvas
    } else {
      canvas = document.createElement('canvas')
    }
    if (canvas.width !== provider.width || canvas.height !== provider.height) {
      canvas.width = provider.width
      canvas.height = provider.height
    }
    provider.render(i, canvas)
    cache.push({ index: i, canvas })
    return canvas
  },

  setVideo(id: string, video: HTMLVideoElement, objectUrl?: string) {
    const e = entry(id)
    e.video = video
    if (objectUrl) e.objectUrls = [...(e.objectUrls ?? []), objectUrl]
  },

  getVideo(id: string | undefined): HTMLVideoElement | undefined {
    return id ? entries.get(id)?.video : undefined
  },

  setAudio(id: string, buffer: AudioBuffer, peaks: Float32Array, objectUrl?: string) {
    const e = entry(id)
    e.audio = buffer
    e.peaks = peaks
    if (objectUrl) e.objectUrls = [...(e.objectUrls ?? []), objectUrl]
  },

  getAudio(id: string | undefined): AudioBuffer | undefined {
    return id ? entries.get(id)?.audio : undefined
  },

  getPeaks(id: string | undefined): Float32Array | undefined {
    return id ? entries.get(id)?.peaks : undefined
  },

  has(id: string): boolean {
    return entries.has(id)
  },

  /** Ids with runtime state, so callers can release what is no longer reachable. */
  trackedIds(): string[] {
    return [...entries.keys()]
  },

  dispose(id: string) {
    const e = entries.get(id)
    if (!e) return
    e.objectUrls?.forEach((url) => URL.revokeObjectURL(url))
    e.cache = []
    if (e.video) {
      e.video.pause()
      e.video.removeAttribute('src')
      e.video.load()
    }
    entries.delete(id)
  },
}

/**
 * Computes normalised min/max peaks for waveform rendering.
 * Returns one value per bucket in 0..1.
 */
export function computePeaks(buffer: AudioBuffer, buckets = 900): Float32Array {
  const data = buffer.getChannelData(0)
  const peaks = new Float32Array(buckets)
  const step = Math.max(1, Math.floor(data.length / buckets))
  let max = 0
  for (let i = 0; i < buckets; i++) {
    const startIdx = i * step
    let peak = 0
    for (let j = 0; j < step; j += 2) {
      const v = Math.abs(data[startIdx + j] ?? 0)
      if (v > peak) peak = v
    }
    peaks[i] = peak
    if (peak > max) max = peak
  }
  if (max > 0) {
    for (let i = 0; i < buckets; i++) peaks[i] /= max
  }
  return peaks
}
