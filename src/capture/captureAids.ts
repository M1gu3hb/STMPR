/**
 * Camera aids: histogram, zebras, focus peaking and safe areas.
 *
 * All analysis runs on a small offscreen sample of the live frame (analysing 4K
 * pixels per frame would stall the preview); the resulting masks are stretched
 * back over the video with smoothing disabled, which is exactly how hardware
 * monitors draw these aids.
 */

export interface HistogramData {
  r: Uint32Array
  g: Uint32Array
  b: Uint32Array
  luma: Uint32Array
}

const SAMPLE_W = 160

/** Samples the video into a small canvas; returns null before first frame. */
function sampleVideo(
  video: HTMLVideoElement,
  sampler: HTMLCanvasElement,
): ImageData | null {
  if (video.readyState < 2 || !video.videoWidth) return null
  const h = Math.max(2, Math.round((video.videoHeight / video.videoWidth) * SAMPLE_W))
  if (sampler.width !== SAMPLE_W || sampler.height !== h) {
    sampler.width = SAMPLE_W
    sampler.height = h
  }
  const ctx = sampler.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  ctx.drawImage(video, 0, 0, SAMPLE_W, h)
  try {
    return ctx.getImageData(0, 0, SAMPLE_W, h)
  } catch {
    return null
  }
}

export function computeHistogram(image: ImageData): HistogramData {
  const r = new Uint32Array(64)
  const g = new Uint32Array(64)
  const b = new Uint32Array(64)
  const luma = new Uint32Array(64)
  const d = image.data
  for (let i = 0; i < d.length; i += 4) {
    r[d[i] >> 2]++
    g[d[i + 1] >> 2]++
    b[d[i + 2] >> 2]++
    const y = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) | 0
    luma[y >> 2]++
  }
  return { r, g, b, luma }
}

/** Draws the RGB + luma histogram into `target`. */
export function drawHistogram(target: HTMLCanvasElement, data: HistogramData) {
  const ctx = target.getContext('2d')
  if (!ctx) return
  const w = target.width
  const h = target.height
  ctx.clearRect(0, 0, w, h)
  ctx.fillStyle = 'rgba(10,10,16,0.85)'
  ctx.fillRect(0, 0, w, h)

  const series: { bins: Uint32Array; color: string }[] = [
    { bins: data.r, color: 'rgba(248,113,113,0.75)' },
    { bins: data.g, color: 'rgba(74,222,128,0.75)' },
    { bins: data.b, color: 'rgba(96,165,250,0.75)' },
    { bins: data.luma, color: 'rgba(255,255,255,0.9)' },
  ]
  for (const { bins, color } of series) {
    let peak = 1
    for (let i = 0; i < bins.length; i++) peak = Math.max(peak, bins[i])
    ctx.strokeStyle = color
    ctx.lineWidth = 1
    ctx.beginPath()
    for (let i = 0; i < bins.length; i++) {
      const x = (i / (bins.length - 1)) * (w - 2) + 1
      const y = h - 1 - (bins[i] / peak) * (h - 4)
      if (i === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    }
    ctx.stroke()
  }
}

/**
 * Zebra mask: diagonal stripes over pixels whose luma exceeds `threshold` (0..1).
 * The mask canvas is small; the caller stretches it over the preview.
 */
export function computeZebraMask(
  video: HTMLVideoElement,
  sampler: HTMLCanvasElement,
  mask: HTMLCanvasElement,
  threshold = 0.95,
  phase = 0,
): boolean {
  const image = sampleVideo(video, sampler)
  if (!image) return false
  const w = image.width
  const h = image.height
  if (mask.width !== w || mask.height !== h) {
    mask.width = w
    mask.height = h
  }
  const ctx = mask.getContext('2d')
  if (!ctx) return false
  const out = ctx.createImageData(w, h)
  const limit = threshold * 255
  const d = image.data
  const o = out.data
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      const luma = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114
      // Animated diagonal stripes make zebras readable over any content.
      if (luma >= limit && (x + y + phase) % 6 < 3) {
        o[i] = 255
        o[i + 1] = 80
        o[i + 2] = 80
        o[i + 3] = 210
      }
    }
  }
  ctx.putImageData(out, 0, 0)
  return true
}

/**
 * Focus-peaking mask: red where the luma gradient is strong (sharp edges).
 * Classic Sobel-lite on the sampled frame.
 */
export function computePeakingMask(
  video: HTMLVideoElement,
  sampler: HTMLCanvasElement,
  mask: HTMLCanvasElement,
  sensitivity = 48,
): boolean {
  const image = sampleVideo(video, sampler)
  if (!image) return false
  const w = image.width
  const h = image.height
  if (mask.width !== w || mask.height !== h) {
    mask.width = w
    mask.height = h
  }
  const ctx = mask.getContext('2d')
  if (!ctx) return false

  const d = image.data
  const luma = new Float32Array(w * h)
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    luma[p] = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114
  }

  const out = ctx.createImageData(w, h)
  const o = out.data
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const p = y * w + x
      const gx = luma[p + 1] - luma[p - 1]
      const gy = luma[p + w] - luma[p - w]
      if (Math.abs(gx) + Math.abs(gy) > sensitivity) {
        const i = p * 4
        o[i] = 255
        o[i + 1] = 60
        o[i + 2] = 60
        o[i + 3] = 235
      }
    }
  }
  ctx.putImageData(out, 0, 0)
  return true
}

export type SafeAreaMode = 'off' | '16:9' | '9:16' | '1:1'

export const SAFE_AREA_MODES: SafeAreaMode[] = ['off', '16:9', '9:16', '1:1']

/** Draws the aspect box + a 10% action-safe inset for the chosen delivery format. */
export function drawSafeArea(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  mode: SafeAreaMode,
) {
  if (mode === 'off') return
  const ratio = mode === '16:9' ? 16 / 9 : mode === '9:16' ? 9 / 16 : 1

  let boxW = w
  let boxH = w / ratio
  if (boxH > h) {
    boxH = h
    boxW = h * ratio
  }
  const x = (w - boxW) / 2
  const y = (h - boxH) / 2

  // Dim everything the delivery format would crop away.
  ctx.save()
  ctx.fillStyle = 'rgba(0,0,0,0.55)'
  ctx.beginPath()
  ctx.rect(0, 0, w, h)
  ctx.rect(x, y, boxW, boxH)
  ctx.fill('evenodd')

  ctx.strokeStyle = 'rgba(255,255,255,0.75)'
  ctx.lineWidth = Math.max(1, w / 900)
  ctx.strokeRect(x, y, boxW, boxH)

  // Action-safe inset.
  ctx.strokeStyle = 'rgba(255,255,255,0.35)'
  ctx.setLineDash([6, 6])
  ctx.strokeRect(x + boxW * 0.05, y + boxH * 0.05, boxW * 0.9, boxH * 0.9)
  ctx.setLineDash([])
  ctx.restore()
}

// ------------------------------------------------------------- capabilities

/** Camera capabilities beyond the TS lib's baseline, feature-checked at runtime. */
export interface RangeCapability {
  min: number
  max: number
  step: number
  value: number
}

export interface CameraControls {
  zoom?: RangeCapability
  focusDistance?: RangeCapability
  exposureCompensation?: RangeCapability
  colorTemperature?: RangeCapability
  /** Modes required to unlock manual focus / white balance, when supported. */
  focusModes?: string[]
  whiteBalanceModes?: string[]
  /** Highest capture size the hardware reports. */
  maxWidth?: number
  maxHeight?: number
}

interface ExtendedCapabilities {
  zoom?: { min?: number; max?: number; step?: number }
  focusDistance?: { min?: number; max?: number; step?: number }
  exposureCompensation?: { min?: number; max?: number; step?: number }
  colorTemperature?: { min?: number; max?: number; step?: number }
  focusMode?: string[]
  whiteBalanceMode?: string[]
  width?: { max?: number }
  height?: { max?: number }
}

interface ExtendedSettings {
  zoom?: number
  focusDistance?: number
  exposureCompensation?: number
  colorTemperature?: number
}

/**
 * Reads what the *actual* device can do. Only ranges the hardware reports come
 * back — the UI renders sliders exclusively for these, never fake knobs.
 */
export function readCameraControls(track: MediaStreamTrack): CameraControls {
  const controls: CameraControls = {}
  if (typeof track.getCapabilities !== 'function') return controls
  let caps: ExtendedCapabilities
  let settings: ExtendedSettings
  try {
    caps = track.getCapabilities() as ExtendedCapabilities
    settings = track.getSettings() as ExtendedSettings
  } catch {
    return controls
  }

  const range = (
    cap: { min?: number; max?: number; step?: number } | undefined,
    value: number | undefined,
  ): RangeCapability | undefined => {
    if (!cap || cap.min === undefined || cap.max === undefined || cap.max <= cap.min) {
      return undefined
    }
    return {
      min: cap.min,
      max: cap.max,
      step: cap.step || (cap.max - cap.min) / 100,
      value: value ?? cap.min,
    }
  }

  controls.zoom = range(caps.zoom, settings.zoom)
  controls.focusDistance = range(caps.focusDistance, settings.focusDistance)
  controls.exposureCompensation = range(caps.exposureCompensation, settings.exposureCompensation)
  controls.colorTemperature = range(caps.colorTemperature, settings.colorTemperature)
  controls.focusModes = caps.focusMode
  controls.whiteBalanceModes = caps.whiteBalanceMode
  controls.maxWidth = caps.width?.max
  controls.maxHeight = caps.height?.max
  return controls
}

/** Applies one advanced constraint, returning false when the device refuses. */
export async function applyCameraSetting(
  track: MediaStreamTrack,
  setting: 'zoom' | 'focusDistance' | 'exposureCompensation' | 'colorTemperature',
  value: number,
): Promise<boolean> {
  try {
    const advanced: Record<string, number | string>[] = [{ [setting]: value }]
    // Manual focus / white balance need their mode switched off auto first.
    if (setting === 'focusDistance') advanced[0].focusMode = 'manual'
    if (setting === 'colorTemperature') advanced[0].whiteBalanceMode = 'manual'
    await track.applyConstraints({ advanced } as MediaTrackConstraints)
    return true
  } catch {
    return false
  }
}
