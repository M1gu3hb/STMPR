/**
 * File import.
 *
 * Selecting several photos at once produces a single stop-motion *sequence* asset
 * rather than N separate stills, because that is what the workflow actually is: the
 * photos are frames of one shot and their order is the animation.
 *
 * Imported bitmaps are downscaled to a sane ceiling before being kept. A phone camera
 * roll of 4000px stills would otherwise cost hundreds of megabytes for footage that
 * only ever renders at 1280x720.
 */

import type { MediaAsset } from '../state/types'
import { assetRegistry, computePeaks, type DrawableFrame } from './assetRegistry'
import { getAudioContext } from '../audio/engine'
import { uid } from '../state/store'

const MAX_DIMENSION = 1920
const THUMB_W = 192
const THUMB_H = 108

function thumbnailFrom(source: DrawableFrame, sw: number, sh: number): string {
  const c = document.createElement('canvas')
  c.width = THUMB_W
  c.height = THUMB_H
  const ctx = c.getContext('2d')
  if (!ctx) return ''
  ctx.fillStyle = '#0d0d14'
  ctx.fillRect(0, 0, THUMB_W, THUMB_H)
  // Cover-fit so the thumbnail matches how the frame is composited.
  const scale = Math.max(THUMB_W / sw, THUMB_H / sh)
  const dw = sw * scale
  const dh = sh * scale
  ctx.drawImage(source, (THUMB_W - dw) / 2, (THUMB_H - dh) / 2, dw, dh)
  try {
    return c.toDataURL('image/jpeg', 0.72)
  } catch {
    return ''
  }
}

/** Decodes a file and downsamples it if it exceeds MAX_DIMENSION. */
async function decodeImage(file: File): Promise<{ frame: DrawableFrame; w: number; h: number }> {
  const bitmap = await createImageBitmap(file)
  const { width, height } = bitmap
  const largest = Math.max(width, height)

  if (largest <= MAX_DIMENSION) return { frame: bitmap, w: width, h: height }

  const scale = MAX_DIMENSION / largest
  const w = Math.round(width * scale)
  const h = Math.round(height * scale)
  const resized = await createImageBitmap(bitmap, { resizeWidth: w, resizeHeight: h })
  bitmap.close()
  return { frame: resized, w, h }
}

function naturalSort(a: File, b: File): number {
  // "frame2.jpg" must sort before "frame10.jpg" — plain string compare gets this wrong,
  // and photo sequences are exactly where it matters.
  return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
}

/**
 * Imports images. Two or more files become one sequence; a single file becomes a still.
 */
export async function importImages(files: File[], fps: number): Promise<MediaAsset | null> {
  const images = files.filter((f) => f.type.startsWith('image/'))
  if (images.length === 0) return null

  const ordered = [...images].sort(naturalSort)
  const frames: DrawableFrame[] = []
  let width = 0
  let height = 0

  for (const file of ordered) {
    try {
      const { frame, w, h } = await decodeImage(file)
      frames.push(frame)
      width ||= w
      height ||= h
    } catch {
      // Skip anything the browser cannot decode rather than failing the whole import.
      continue
    }
  }

  if (frames.length === 0) return null

  const id = uid('asset')
  assetRegistry.setFrames(id, frames)

  const isSequence = frames.length > 1
  return {
    id,
    kind: isSequence ? 'sequence' : 'image',
    name: isSequence
      ? `Secuencia (${frames.length} frames)`
      : ordered[0].name.replace(/\.[^.]+$/, ''),
    frameCount: frames.length,
    duration: isSequence ? frames.length / fps : undefined,
    width,
    height,
    thumbnail: thumbnailFrom(frames[0], width, height),
  }
}

export async function importVideo(file: File): Promise<MediaAsset | null> {
  if (!file.type.startsWith('video/')) return null

  const url = URL.createObjectURL(file)
  const video = document.createElement('video')
  video.src = url
  video.muted = true
  video.playsInline = true
  video.preload = 'auto'
  // Needed so the element can be drawn into a canvas that we later read back.
  video.crossOrigin = 'anonymous'

  const ready = await new Promise<boolean>((resolve) => {
    const done = () => resolve(true)
    const fail = () => resolve(false)
    video.addEventListener('loadeddata', done, { once: true })
    video.addEventListener('error', fail, { once: true })
    // Do not hang the UI forever on a file the browser cannot decode.
    setTimeout(fail, 12000)
  })

  if (!ready) {
    URL.revokeObjectURL(url)
    return null
  }

  // Seek slightly in so the poster frame is not a black leader frame.
  await new Promise<void>((resolve) => {
    video.addEventListener('seeked', () => resolve(), { once: true })
    video.currentTime = Math.min(0.1, (video.duration || 1) / 10)
    setTimeout(resolve, 2000)
  })

  const id = uid('asset')
  assetRegistry.setVideo(id, video, url)

  return {
    id,
    kind: 'video',
    name: file.name.replace(/\.[^.]+$/, ''),
    frameCount: 1,
    duration: Number.isFinite(video.duration) ? video.duration : 5,
    width: video.videoWidth,
    height: video.videoHeight,
    thumbnail: thumbnailFrom(video as never, video.videoWidth || 16, video.videoHeight || 9),
  }
}

export async function importAudio(file: File): Promise<MediaAsset | null> {
  if (!file.type.startsWith('audio/')) return null

  const ctx = getAudioContext()
  let buffer: AudioBuffer
  try {
    buffer = await ctx.decodeAudioData(await file.arrayBuffer())
  } catch {
    return null
  }

  const id = uid('asset')
  assetRegistry.setAudio(id, buffer, computePeaks(buffer))

  return {
    id,
    kind: 'audio',
    name: file.name.replace(/\.[^.]+$/, ''),
    frameCount: 0,
    duration: buffer.duration,
    thumbnail: '',
  }
}

/** Routes a mixed drop/selection to the right importer. */
export async function importFiles(files: File[], fps: number): Promise<MediaAsset[]> {
  const images = files.filter((f) => f.type.startsWith('image/'))
  const videos = files.filter((f) => f.type.startsWith('video/'))
  const audios = files.filter((f) => f.type.startsWith('audio/'))

  const assets: MediaAsset[] = []

  if (images.length > 0) {
    const asset = await importImages(images, fps)
    if (asset) assets.push(asset)
  }
  for (const file of videos) {
    const asset = await importVideo(file)
    if (asset) assets.push(asset)
  }
  for (const file of audios) {
    const asset = await importAudio(file)
    if (asset) assets.push(asset)
  }

  return assets
}
