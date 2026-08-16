/**
 * Object tracking — Lucas-Kanade optical flow over the clip's real frames.
 *
 * The user draws a box; features are detected inside it and followed frame to
 * frame with `cv.calcOpticalFlowPyrLK`. The per-frame median displacement becomes
 * a serialisable trajectory (`clip.motionTrack`) with a confidence score; when too
 * many points die, features are re-detected inside the box's current position.
 * Frames with no usable flow interpolate between their neighbours at apply time.
 *
 * This replaces the old "Ver estado de la función" prototype with the real thing.
 */

import { loadOpenCV, type Cv, type CvMat, type CvSize } from './opencv.ts'
import type { Clip, MotionTrackPoint, Project } from '../state/types.ts'
import { assetTicks, clipSourceTick, findAsset } from '../state/store.ts'
import { ensureDecoded } from '../media/assetRegistry.ts'
import { getVideoDecoder } from '../media/videoDecoder.ts'
import { frameIndexAtTick } from '../core/time.ts'

const PROXY_MAX = 420
const MAX_FEATURES = 60
/**
 * Two surviving features already give a usable translation estimate (median of
 * their displacements); a low-texture subject — e.g. a flat shape whose far side
 * touches the frame edge — often exposes only two corners.
 */
const MIN_FEATURES = 2
/** Below this survival ratio the tracker re-detects inside the moved region. */
const REDETECT_RATIO = 0.4
/**
 * Forward-backward validation: track prev→next, then next→prev, and drop any
 * feature whose round trip misses its origin by more than this many proxy pixels.
 * LK happily reports `status = 1` on a wrong minimum; the round trip does not lie.
 */
const FB_MAX_ERROR = 2

export interface TrackRequest {
  project: Project
  clip: Clip
  /** Normalised region over the media frame to follow. */
  region: { x: number; y: number; w: number; h: number }
  onProgress?: (fraction: number) => void
  signal?: AbortSignal
}

interface FramePixels {
  tick: number
  canvas: HTMLCanvasElement
}

/** Yields the clip's frames (proxy-sized) in play order, with their source ticks. */
async function* clipFrames(
  project: Project,
  clip: Clip,
  signal?: AbortSignal,
): AsyncGenerator<FramePixels> {
  const proxy = document.createElement('canvas')
  const step = 1 / ((clip.fps ?? project.fps) * (clip.speed ?? 1))

  for (let local = 0; local < clip.duration - 1e-6; local += step) {
    if (signal?.aborted) throw new Error('Seguimiento cancelado.')

    let source: CanvasImageSource
    let tick: number

    if (clip.kind === 'video') {
      const decoder = getVideoDecoder(clip.assetId)
      if (!decoder) break
      const sourceTime = (clip.sourceStartSec ?? 0) + local * (clip.speed ?? 1)
      const frame = await decoder.ensureFrame(sourceTime, false, signal)
      if (!frame) continue
      source = frame.canvas
      tick = Math.round(sourceTime * (clip.fps ?? project.fps))
    } else {
      const asset = findAsset(project, clip.assetId)
      if (!asset?.frames) break
      tick = clipSourceTick(clip, local, assetTicks(asset))
      const index = frameIndexAtTick(asset.frames, tick)
      if (index < 0) continue
      const decoded = await ensureDecoded(asset.frames[index].blobId)
      if (!decoded) continue
      source = decoded as CanvasImageSource
    }

    const size = source as { width?: number; height?: number; videoWidth?: number }
    const sw = size.width ?? size.videoWidth ?? 0
    const sh = size.height ?? 0
    if (!sw || !sh) continue
    const scale = Math.min(1, PROXY_MAX / Math.max(sw, sh))
    const w = Math.max(2, Math.round(sw * scale))
    const h = Math.max(2, Math.round(sh * scale))
    if (proxy.width !== w || proxy.height !== h) {
      proxy.width = w
      proxy.height = h
    }
    const ctx = proxy.getContext('2d', { willReadFrequently: true })!
    ctx.drawImage(source, 0, 0, w, h)
    yield { tick, canvas: proxy }
  }
}

function toGray(cv: Cv, canvas: HTMLCanvasElement): CvMat {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height)
  const rgba = cv.matFromImageData(image)
  const gray = new cv.Mat()
  cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY)
  rgba.delete()
  return gray
}

/** Detects features inside `region` (normalised) of a gray frame. */
function detectFeatures(
  cv: Cv,
  gray: CvMat,
  region: { x: number; y: number; w: number; h: number },
): { x: number; y: number }[] {
  const corners = new cv.Mat()
  try {
    cv.goodFeaturesToTrack(gray, corners, MAX_FEATURES, 0.01, 4)
    const points: { x: number; y: number }[] = []
    const rx = region.x * gray.cols
    const ry = region.y * gray.rows
    const rw = region.w * gray.cols
    const rh = region.h * gray.rows
    for (let i = 0; i < corners.rows; i++) {
      const x = corners.data32F[i * 2]
      const y = corners.data32F[i * 2 + 1]
      if (x >= rx && x <= rx + rw && y >= ry && y <= ry + rh) points.push({ x, y })
    }
    return points
  } finally {
    corners.delete()
  }
}

function median(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  // Even counts average the middle pair — picking either element alone lets a
  // single outlier (e.g. one mis-matched corner out of two) steer the whole track.
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
}

/** Runs the tracker over the clip and returns the trajectory. */
export async function trackClip(request: TrackRequest): Promise<MotionTrackPoint[]> {
  const cv = await loadOpenCV()
  const { project, clip, region, onProgress, signal } = request

  const totalFrames = Math.max(
    1,
    Math.round(clip.duration * (clip.fps ?? project.fps) * (clip.speed ?? 1)),
  )

  const points: MotionTrackPoint[] = []
  let prevGray: CvMat | null = null
  let features: { x: number; y: number }[] = []
  let initialCount = 0
  /** Accumulated offset of the tracked region, normalised. */
  let offsetX = 0
  let offsetY = 0
  let processed = 0

  // A 21px window with 4 pyramid levels follows displacements of ~80px per frame
  // on the proxy — stop-motion subjects jump far between captures.
  const winSize: CvSize = new cv.Size(21, 21)
  const maxPyramidLevel = 4

  try {
    for await (const frame of clipFrames(project, clip, signal)) {
      const gray = toGray(cv, frame.canvas)
      const w = gray.cols
      const h = gray.rows

      if (!prevGray) {
        features = detectFeatures(cv, gray, region)
        initialCount = features.length
        if (initialCount < MIN_FEATURES) {
          gray.delete()
          throw new Error(
            'No hay suficiente textura dentro del recuadro para seguirlo. Elige una zona con más detalle.',
          )
        }
        points.push({ tick: frame.tick, dx: 0, dy: 0, confidence: 1 })
        prevGray = gray
        processed++
        onProgress?.(processed / totalFrames)
        continue
      }

      // Build prev/next point mats.
      const prevPts = new cv.Mat(features.length, 1, cv.CV_32FC2)
      for (let i = 0; i < features.length; i++) {
        prevPts.data32F[i * 2] = features[i].x
        prevPts.data32F[i * 2 + 1] = features[i].y
      }
      const nextPts = new cv.Mat()
      const status = new cv.Mat()
      const err = new cv.Mat()
      const backPts = new cv.Mat()
      const backStatus = new cv.Mat()
      const backErr = new cv.Mat()

      try {
        cv.calcOpticalFlowPyrLK(prevGray, gray, prevPts, nextPts, status, err, winSize, maxPyramidLevel)
        // Round trip: a genuine match tracked backwards lands on its origin.
        cv.calcOpticalFlowPyrLK(gray, prevGray, nextPts, backPts, backStatus, backErr, winSize, maxPyramidLevel)

        const dxs: number[] = []
        const dys: number[] = []
        const survivors: { x: number; y: number }[] = []
        for (let i = 0; i < features.length; i++) {
          if (status.data[i] !== 1 || backStatus.data[i] !== 1) continue
          const nx = nextPts.data32F[i * 2]
          const ny = nextPts.data32F[i * 2 + 1]
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue
          const fbx = backPts.data32F[i * 2] - features[i].x
          const fby = backPts.data32F[i * 2 + 1] - features[i].y
          if (fbx * fbx + fby * fby > FB_MAX_ERROR * FB_MAX_ERROR) continue
          dxs.push(nx - features[i].x)
          dys.push(ny - features[i].y)
          survivors.push({ x: nx, y: ny })
        }

        const confidence = initialCount > 0 ? survivors.length / initialCount : 0
        // One FB-validated survivor is already trustworthy — the round trip
        // filtered the liars out.
        if (survivors.length >= 1) {
          offsetX += median(dxs) / w
          offsetY += median(dys) / h
          points.push({
            tick: frame.tick,
            dx: offsetX,
            dy: offsetY,
            confidence: Math.min(1, confidence),
          })
          features = survivors
        }
        // Lost too much: re-detect inside the region at its current position.
        if (confidence < REDETECT_RATIO || survivors.length < MIN_FEATURES) {
          const moved = {
            x: Math.max(0, Math.min(1, region.x + offsetX)),
            y: Math.max(0, Math.min(1, region.y + offsetY)),
            w: region.w,
            h: region.h,
          }
          const fresh = detectFeatures(cv, gray, moved)
          if (fresh.length >= MIN_FEATURES) {
            features = fresh
            initialCount = fresh.length
          }
        }
      } finally {
        prevPts.delete()
        nextPts.delete()
        status.delete()
        err.delete()
        backPts.delete()
        backStatus.delete()
        backErr.delete()
      }

      prevGray.delete()
      prevGray = gray
      processed++
      onProgress?.(Math.min(1, processed / totalFrames))
    }
  } finally {
    prevGray?.delete()
  }

  if (points.length < 2) {
    throw new Error('El clip no tiene suficientes frames para seguir el objeto.')
  }
  return points
}
