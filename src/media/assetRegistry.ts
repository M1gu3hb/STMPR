/**
 * Runtime store for decoded media, kept deliberately outside React state.
 *
 * Images are held as ImageBitmap (or canvas, for procedurally drawn demo frames)
 * so drawImage stays cheap. Object URLs created for imported files are tracked so
 * they can be revoked on disposal — importing many files during a long session
 * otherwise leaks memory.
 */

export type DrawableFrame = ImageBitmap | HTMLCanvasElement | HTMLImageElement

/**
 * A sequence whose frames are drawn on demand instead of being held in memory.
 *
 * The built-in demo scene uses this: 48 frames at 1280x720 would cost ~180 MB as
 * decoded bitmaps, while rendering each frame costs a couple of milliseconds. A tiny
 * LRU of reusable canvases keeps playback smooth at a fixed, small memory cost.
 */
export interface FrameProvider {
  frameCount: number
  width: number
  height: number
  render: (index: number, target: HTMLCanvasElement) => void
}

const LRU_SIZE = 6

interface RegistryEntry {
  frames?: DrawableFrame[]
  provider?: FrameProvider
  /** Rendered provider frames, most-recently-used last. */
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
  setFrames(id: string, frames: DrawableFrame[], objectUrls?: string[]) {
    const e = entry(id)
    e.frames = frames
    if (objectUrls) e.objectUrls = [...(e.objectUrls ?? []), ...objectUrls]
  },

  getFrames(id: string | undefined): DrawableFrame[] | undefined {
    return id ? entries.get(id)?.frames : undefined
  },

  setProvider(id: string, provider: FrameProvider) {
    const e = entry(id)
    e.provider = provider
    e.cache = []
  },

  /** Number of frames in a sequence, whether stored or generated on demand. */
  frameCount(id: string | undefined): number {
    if (!id) return 0
    const e = entries.get(id)
    if (!e) return 0
    return e.provider?.frameCount ?? e.frames?.length ?? 0
  },

  /** Returns the frame at `index`, clamped to the available range. */
  getFrame(id: string | undefined, index: number): DrawableFrame | undefined {
    if (!id) return undefined
    const e = entries.get(id)
    if (!e) return undefined

    if (e.provider) {
      const { provider } = e
      const i = Math.max(0, Math.min(provider.frameCount - 1, Math.floor(index)))
      const cache = (e.cache ??= [])

      const hitAt = cache.findIndex((c) => c.index === i)
      if (hitAt >= 0) {
        // Move to most-recently-used.
        const [hit] = cache.splice(hitAt, 1)
        cache.push(hit)
        return hit.canvas
      }

      // Recycle the least-recently-used canvas once the pool is full.
      let canvas: HTMLCanvasElement
      if (cache.length >= LRU_SIZE) {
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
    }

    const frames = e.frames
    if (!frames || frames.length === 0) return undefined
    const i = Math.max(0, Math.min(frames.length - 1, Math.floor(index)))
    return frames[i]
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

  dispose(id: string) {
    const e = entries.get(id)
    if (!e) return
    e.objectUrls?.forEach((url) => URL.revokeObjectURL(url))
    e.cache = []
    e.frames?.forEach((f) => {
      if (typeof ImageBitmap !== 'undefined' && f instanceof ImageBitmap) f.close()
    })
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
