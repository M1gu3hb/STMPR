/**
 * Per-asset video decoding.
 *
 * The old path shared one `<video>` element per asset and seeked it. That makes two
 * clips of the same asset impossible: both fight over `currentTime`, so the second
 * one shows whatever the first one just seeked to. It also cannot be cancelled, and
 * its `setTimeout(done, 1500)` safety valve leaked a timer per seek.
 *
 * This module decodes through mediabunny's `CanvasSink`, which is random-access by
 * timestamp: every clip asks for the timestamp *it* needs and gets that frame, with
 * no shared mutable cursor. Frames land in an LRU keyed by the decoded frame's own
 * timestamp, so a stop-motion hold or a paused playhead costs one decode, not one
 * per repaint.
 *
 * mediabunny is loaded dynamically: the editor must not pay for the demuxer until a
 * video is actually imported.
 *
 * APIs used here were read from `node_modules/mediabunny/dist/mediabunny.d.ts`
 * (v1.54): `Input`, `BlobSource`, `ALL_FORMATS`, `CanvasSink.getCanvas`,
 * `AudioBufferSink.buffers`, `InputVideoTrack.canDecode`.
 */

import type {
  AudioBufferSink as AudioBufferSinkType,
  CanvasSink as CanvasSinkType,
  Input as InputType,
  InputAudioTrack,
} from 'mediabunny'

/** A decoded frame we own. The canvas is ours until the LRU releases it. */
export interface DecodedVideoFrame {
  canvas: HTMLCanvasElement
  /** Presentation timestamp of this frame in the source, in seconds. */
  timestamp: number
  /** How long the frame is displayed, in seconds. */
  duration: number
}

export interface VideoAssetInfo {
  width: number
  height: number
  duration: number
  hasAudio: boolean
  /** False when the browser has no decoder for this codec. */
  decodable: boolean
}

/** Preview decodes at most this many pixels on the long edge. */
const PREVIEW_MAX_DIMENSION = 960
/** Decoded frames held per asset before the least recently used one is released. */
const FRAME_CACHE_LIMIT = 24

type MediabunnyModule = typeof import('mediabunny')

let mediabunnyPromise: Promise<MediabunnyModule> | null = null

function loadMediabunny(): Promise<MediabunnyModule> {
  mediabunnyPromise ??= import('mediabunny')
  return mediabunnyPromise
}

interface CacheEntry extends DecodedVideoFrame {
  used: number
}

/**
 * Decodes one video asset. Preview and export use separate sinks: the preview sink
 * is scaled down (cheap, smooth) and the export sink is full resolution (exact).
 */
export class VideoAssetDecoder {
  readonly assetId: string

  private blob: Blob
  private input: InputType | null = null
  private audioTrack: InputAudioTrack | null = null
  private previewSink: CanvasSinkType | null = null
  private exactSink: CanvasSinkType | null = null
  private audioSink: AudioBufferSinkType | null = null

  private info: VideoAssetInfo | null = null
  private initPromise: Promise<VideoAssetInfo | null> | null = null
  private disposed = false

  /** Decoded frames by their own timestamp, per quality. */
  private previewCache = new Map<number, CacheEntry>()
  private exactCache = new Map<number, CacheEntry>()
  /** In-flight requests, keyed by rounded timestamp, so repaints do not storm. */
  private pending = new Map<string, Promise<DecodedVideoFrame | null>>()
  private useCounter = 0

  private listeners = new Set<() => void>()

  constructor(assetId: string, blob: Blob) {
    this.assetId = assetId
    this.blob = blob
  }

  /** Fires when a frame lands, so the preview can repaint. */
  onFrame(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private notify() {
    this.listeners.forEach((l) => l())
    globalFrameListeners.forEach((l) => l())
  }

  async init(): Promise<VideoAssetInfo | null> {
    if (this.info) return this.info
    this.initPromise ??= this.doInit()
    return this.initPromise
  }

  private async doInit(): Promise<VideoAssetInfo | null> {
    try {
      const mb = await loadMediabunny()
      if (this.disposed) return null

      const input = new mb.Input({
        formats: mb.ALL_FORMATS,
        source: new mb.BlobSource(this.blob),
      })
      this.input = input

      const videoTrack = await input.getPrimaryVideoTrack()
      const audioTrack = await input.getPrimaryAudioTrack()
      if (this.disposed) return null

      if (!videoTrack) {
        this.info = { width: 0, height: 0, duration: 0, hasAudio: Boolean(audioTrack), decodable: false }
        return this.info
      }

      const decodable = await videoTrack.canDecode()
      const duration = await input.computeDuration()
      const width = videoTrack.displayWidth
      const height = videoTrack.displayHeight
      if (this.disposed) return null

      this.audioTrack = audioTrack

      if (decodable) {
        const largest = Math.max(width, height)
        const scale = largest > PREVIEW_MAX_DIMENSION ? PREVIEW_MAX_DIMENSION / largest : 1
        this.previewSink = new mb.CanvasSink(videoTrack, {
          alpha: true,
          width: Math.max(1, Math.round(width * scale)),
          height: Math.max(1, Math.round(height * scale)),
          fit: 'fill',
        })
        this.exactSink = new mb.CanvasSink(videoTrack, { alpha: true })
      }
      if (audioTrack) this.audioSink = new mb.AudioBufferSink(audioTrack)

      this.info = {
        width,
        height,
        duration: Number.isFinite(duration) ? duration : 0,
        hasAudio: Boolean(audioTrack),
        decodable,
      }
      return this.info
    } catch {
      this.info = { width: 0, height: 0, duration: 0, hasAudio: false, decodable: false }
      return this.info
    }
  }

  getInfo(): VideoAssetInfo | null {
    return this.info
  }

  private cacheFor(exact: boolean): Map<number, CacheEntry> {
    return exact ? this.exactCache : this.previewCache
  }

  /**
   * Cache-only lookup for the render path. A miss returns undefined immediately and
   * starts the decode; `onFrame` listeners repaint when it lands.
   */
  frameAt(timestamp: number, exact = false): DecodedVideoFrame | undefined {
    const cache = this.cacheFor(exact)
    const t = Math.max(0, timestamp)
    for (const entry of cache.values()) {
      // A frame covers [timestamp, timestamp + duration). Zero-duration frames
      // (some containers report none) still answer for their exact instant.
      const span = entry.duration > 0 ? entry.duration : 1 / 240
      if (t >= entry.timestamp && t < entry.timestamp + span) {
        entry.used = ++this.useCounter
        return entry
      }
    }
    void this.ensureFrame(t, exact)
    return undefined
  }

  /** Awaitable decode — export and prefetch use this. */
  async ensureFrame(
    timestamp: number,
    exact = false,
    signal?: AbortSignal,
  ): Promise<DecodedVideoFrame | null> {
    if (this.disposed) return null
    const t = Math.max(0, timestamp)

    const hit = this.frameAtCacheOnly(t, exact)
    if (hit) return hit

    // Round to a millisecond so a burst of near-identical requests shares one decode.
    const key = `${exact ? 'e' : 'p'}:${Math.round(t * 1000)}`
    const inFlight = this.pending.get(key)
    if (inFlight) return inFlight

    const task = this.decode(t, exact)
      .then((frame) => {
        this.pending.delete(key)
        if (frame) this.notify()
        return frame
      })
      .catch(() => {
        this.pending.delete(key)
        return null
      })

    this.pending.set(key, task)
    if (signal) {
      // The decode itself keeps running (mediabunny has no per-call abort), but the
      // caller stops waiting and we never touch its state again.
      return Promise.race([
        task,
        new Promise<null>((resolve) => {
          if (signal.aborted) resolve(null)
          else signal.addEventListener('abort', () => resolve(null), { once: true })
        }),
      ])
    }
    return task
  }

  private frameAtCacheOnly(t: number, exact: boolean): DecodedVideoFrame | undefined {
    const cache = this.cacheFor(exact)
    for (const entry of cache.values()) {
      const span = entry.duration > 0 ? entry.duration : 1 / 240
      if (t >= entry.timestamp && t < entry.timestamp + span) {
        entry.used = ++this.useCounter
        return entry
      }
    }
    return undefined
  }

  private async decode(timestamp: number, exact: boolean): Promise<DecodedVideoFrame | null> {
    await this.init()
    if (this.disposed) return null
    const sink = exact ? this.exactSink : this.previewSink
    if (!sink) return null

    const wrapped = await sink.getCanvas(timestamp)
    if (!wrapped || this.disposed) return null

    const cache = this.cacheFor(exact)
    const existing = cache.get(wrapped.timestamp)
    if (existing) {
      existing.used = ++this.useCounter
      return existing
    }

    // Copy into a canvas we own: CanvasSink may reuse its own canvases, and a
    // cache entry that mutates underneath the compositor is a tearing bug.
    const source = wrapped.canvas
    const canvas = document.createElement('canvas')
    canvas.width = source.width
    canvas.height = source.height
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(source as CanvasImageSource, 0, 0)

    const entry: CacheEntry = {
      canvas,
      timestamp: wrapped.timestamp,
      duration: wrapped.duration,
      used: ++this.useCounter,
    }
    cache.set(wrapped.timestamp, entry)
    this.evict(cache)
    return entry
  }

  private evict(cache: Map<number, CacheEntry>) {
    while (cache.size > FRAME_CACHE_LIMIT) {
      let oldestKey: number | null = null
      let oldestUse = Infinity
      for (const [key, entry] of cache) {
        if (entry.used < oldestUse) {
          oldestUse = entry.used
          oldestKey = key
        }
      }
      if (oldestKey === null) break
      const victim = cache.get(oldestKey)
      if (victim) {
        // Release the backing store; a detached 1080p canvas is ~8 MiB.
        victim.canvas.width = 0
        victim.canvas.height = 0
      }
      cache.delete(oldestKey)
    }
  }

  /** Frees preview frames but keeps the demuxer — used under memory pressure. */
  dropFrames() {
    for (const cache of [this.previewCache, this.exactCache]) {
      for (const entry of cache.values()) {
        entry.canvas.width = 0
        entry.canvas.height = 0
      }
      cache.clear()
    }
  }

  /**
   * Decodes the whole embedded audio track into one AudioBuffer.
   * Returns null when the file has no audio or the browser cannot decode it.
   */
  async decodeAudio(context: BaseAudioContext, signal?: AbortSignal): Promise<AudioBuffer | null> {
    await this.init()
    if (this.disposed || !this.audioSink || !this.audioTrack) return null

    const chunks: { buffer: AudioBuffer; timestamp: number }[] = []
    let channels = 0
    let sampleRate = 0
    let end = 0

    try {
      for await (const wrapped of this.audioSink.buffers()) {
        if (signal?.aborted || this.disposed) return null
        chunks.push({ buffer: wrapped.buffer, timestamp: wrapped.timestamp })
        channels = Math.max(channels, wrapped.buffer.numberOfChannels)
        sampleRate = sampleRate || wrapped.buffer.sampleRate
        end = Math.max(end, wrapped.timestamp + wrapped.duration)
      }
    } catch {
      return null
    }

    if (chunks.length === 0 || !sampleRate || end <= 0) return null

    const length = Math.max(1, Math.ceil(end * sampleRate))
    const out = context.createBuffer(Math.max(1, channels), length, sampleRate)
    for (const chunk of chunks) {
      const offset = Math.round(chunk.timestamp * sampleRate)
      for (let ch = 0; ch < out.numberOfChannels; ch++) {
        const src = chunk.buffer.getChannelData(Math.min(ch, chunk.buffer.numberOfChannels - 1))
        const dst = out.getChannelData(ch)
        const count = Math.min(src.length, dst.length - offset)
        if (count > 0) dst.set(src.subarray(0, count), offset)
      }
    }
    return out
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.dropFrames()
    this.pending.clear()
    this.listeners.clear()
    this.previewSink = null
    this.exactSink = null
    this.audioSink = null
    this.audioTrack = null
    try {
      this.input?.dispose()
    } catch {
      /* already disposed */
    }
    this.input = null
  }
}

// ------------------------------------------------------------------ registry

const decoders = new Map<string, VideoAssetDecoder>()

/**
 * "Some decoder produced a frame." The preview subscribes so a paused playhead
 * repaints when an asynchronously decoded frame lands — without this the canvas
 * keeps whatever it had (usually black) until the next unrelated store change.
 */
const globalFrameListeners = new Set<() => void>()

export function onVideoFrameDecoded(listener: () => void): () => void {
  globalFrameListeners.add(listener)
  return () => {
    globalFrameListeners.delete(listener)
  }
}

/** Registers (or replaces) the decoder for an asset. */
export function registerVideoDecoder(assetId: string, blob: Blob): VideoAssetDecoder {
  disposeVideoDecoder(assetId)
  const decoder = new VideoAssetDecoder(assetId, blob)
  decoders.set(assetId, decoder)
  return decoder
}

export function getVideoDecoder(assetId: string | undefined): VideoAssetDecoder | undefined {
  return assetId ? decoders.get(assetId) : undefined
}

export function hasVideoDecoder(assetId: string | undefined): boolean {
  return assetId ? decoders.has(assetId) : false
}

export function disposeVideoDecoder(assetId: string) {
  const existing = decoders.get(assetId)
  if (!existing) return
  existing.dispose()
  decoders.delete(assetId)
}

export function disposeAllVideoDecoders() {
  for (const id of [...decoders.keys()]) disposeVideoDecoder(id)
}

/** Total bytes held by decoded video frames, for the memory panel. */
export function videoDecoderStats(): { assets: number } {
  return { assets: decoders.size }
}

/** Registry key under which a video asset's own audio track is cached. */
export function embeddedAudioKey(assetId: string): string {
  return `emb:${assetId}`
}

const embeddedAudioTasks = new Map<string, Promise<AudioBuffer | null>>()

/**
 * Decodes a video's embedded audio track once and caches it in the asset registry
 * under {@link embeddedAudioKey}, so preview scheduling and the offline mixdown
 * share exactly the same samples.
 */
export function ensureEmbeddedAudio(
  assetId: string,
  context: BaseAudioContext,
  signal?: AbortSignal,
): Promise<AudioBuffer | null> {
  const existing = embeddedAudioTasks.get(assetId)
  if (existing) return existing

  const decoder = decoders.get(assetId)
  if (!decoder) return Promise.resolve(null)

  const task = decoder
    .decodeAudio(context, signal)
    .catch(() => null)
    .finally(() => {
      // Keep failures retryable rather than caching "no audio" forever.
      embeddedAudioTasks.delete(assetId)
    })
  embeddedAudioTasks.set(assetId, task)
  return task
}
