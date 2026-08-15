/**
 * File import.
 *
 * Selecting several photos at once produces a single stop-motion *sequence* asset
 * whose photographs become individually editable FrameItems: the photos are frames
 * of one shot and their order is the animation.
 *
 * Originals are never destructively resized: the source Blob is stored as-is (in
 * memory and IndexedDB), decoding to a bounded preview size happens lazily in the
 * asset registry, and thumbnails are generated once here.
 */

import type { FrameItem, MediaAsset } from '../state/types.ts'
import { assetRegistry, blobStore, computePeaks } from './assetRegistry.ts'
import { makeThumbnail, thumbnailStore } from './thumbnails.ts'
import { getAudioContext } from '../audio/engine.ts'
import { uid } from '../state/store.ts'
import { persistBlob, persistThumbnail } from '../persistence/projectRepository.ts'

export interface ImportProgress {
  done: number
  total: number
  currentName: string
}

export interface ImportOutcome {
  assets: MediaAsset[]
  /** Files the browser could not decode, with the reason. */
  skipped: { name: string; reason: string }[]
}

function naturalSort(a: File, b: File): number {
  // "frame2.jpg" must sort before "frame10.jpg" — plain string compare gets this wrong,
  // and photo sequences are exactly where it matters.
  return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
}

/** Decodes just enough of an image to know its size and produce a thumbnail. */
async function probeImage(
  file: File,
): Promise<{ width: number; height: number; thumbnail: string } | null> {
  try {
    // createImageBitmap honours EXIF orientation ("from-image" is the default
    // in the browsers we target), so portrait photos import upright.
    const probe = await createImageBitmap(file, {
      resizeWidth: 384,
      resizeQuality: 'low',
    })
    const full = await createImageBitmap(file)
    const size = { width: full.width, height: full.height }
    full.close()
    const thumbnail = makeThumbnail(probe, probe.width, probe.height)
    probe.close()
    return { ...size, thumbnail }
  } catch {
    return null
  }
}

/**
 * Imports images. Two or more files become one sequence of FrameItems; a single
 * file becomes a still. Persists blobs and thumbnails as it goes.
 */
export async function importImages(
  files: File[],
  onProgress?: (p: ImportProgress) => void,
): Promise<{ asset: MediaAsset | null; skipped: { name: string; reason: string }[] }> {
  const images = files.filter((f) => f.type.startsWith('image/'))
  const skipped: { name: string; reason: string }[] = files
    .filter((f) => !f.type.startsWith('image/'))
    .map((f) => ({ name: f.name, reason: 'No es una imagen' }))
  if (images.length === 0) return { asset: null, skipped }

  const ordered = [...images].sort(naturalSort)
  const frames: FrameItem[] = []
  let width = 0
  let height = 0

  for (let i = 0; i < ordered.length; i++) {
    const file = ordered[i]
    onProgress?.({ done: i, total: ordered.length, currentName: file.name })

    const probed = await probeImage(file)
    if (!probed) {
      skipped.push({ name: file.name, reason: 'El navegador no pudo decodificarla' })
      continue
    }

    const blobId = uid('blob')
    blobStore.put(blobId, file)
    thumbnailStore.set(blobId, probed.thumbnail)
    // Persistence is best-effort here; autosave surfaces storage errors globally.
    void persistBlob(blobId, file).catch(() => {})
    void persistThumbnail(blobId, probed.thumbnail).catch(() => {})

    frames.push({ id: uid('frame'), blobId, hold: 1, enabled: true })
    width ||= probed.width
    height ||= probed.height
  }

  onProgress?.({ done: ordered.length, total: ordered.length, currentName: '' })
  if (frames.length === 0) return { asset: null, skipped }

  const id = uid('asset')
  const isSequence = frames.length > 1
  const asset: MediaAsset = {
    id,
    kind: isSequence ? 'sequence' : 'image',
    name: isSequence
      ? `Secuencia (${frames.length} frames)`
      : ordered[0].name.replace(/\.[^.]+$/, ''),
    frames,
    frameCount: frames.length,
    width,
    height,
  }
  // The bin card shows the first frame's thumbnail.
  const first = thumbnailStore.get(frames[0].blobId)
  if (first) {
    thumbnailStore.set(id, first)
    void persistThumbnail(id, first).catch(() => {})
  }
  return { asset, skipped }
}

export async function importVideo(file: File): Promise<MediaAsset | null> {
  if (!file.type.startsWith('video/')) return null

  const url = URL.createObjectURL(file)
  const video = document.createElement('video')
  video.src = url
  video.muted = true
  video.playsInline = true
  video.preload = 'auto'

  const ready = await new Promise<boolean>((resolve) => {
    const done = () => resolve(true)
    const fail = () => resolve(false)
    video.addEventListener('loadeddata', done, { once: true })
    video.addEventListener('error', fail, { once: true })
    // Do not hang the UI forever on a file the browser cannot decode.
    setTimeout(fail, 12000)
  })

  if (!ready || !video.videoWidth) {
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
  const blobId = uid('blob')
  blobStore.put(blobId, file)
  void persistBlob(blobId, file).catch(() => {})
  assetRegistry.setVideo(id, video, url)

  const thumbnail = makeThumbnail(video, video.videoWidth, video.videoHeight)
  if (thumbnail) {
    thumbnailStore.set(id, thumbnail)
    void persistThumbnail(id, thumbnail).catch(() => {})
  }

  return {
    id,
    kind: 'video',
    name: file.name.replace(/\.[^.]+$/, ''),
    frameCount: 1,
    duration: Number.isFinite(video.duration) ? video.duration : 5,
    width: video.videoWidth,
    height: video.videoHeight,
    blobId,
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
  const blobId = uid('blob')
  blobStore.put(blobId, file)
  void persistBlob(blobId, file).catch(() => {})
  assetRegistry.setAudio(id, buffer, computePeaks(buffer))

  return {
    id,
    kind: 'audio',
    name: file.name.replace(/\.[^.]+$/, ''),
    frameCount: 0,
    duration: buffer.duration,
    blobId,
  }
}

/** Routes a mixed drop/selection to the right importer. */
export async function importFiles(
  files: File[],
  onProgress?: (p: ImportProgress) => void,
): Promise<ImportOutcome> {
  const images = files.filter((f) => f.type.startsWith('image/'))
  const videos = files.filter((f) => f.type.startsWith('video/'))
  const audios = files.filter((f) => f.type.startsWith('audio/'))
  const others = files.filter(
    (f) =>
      !f.type.startsWith('image/') && !f.type.startsWith('video/') && !f.type.startsWith('audio/'),
  )

  const assets: MediaAsset[] = []
  const skipped: { name: string; reason: string }[] = others.map((f) => ({
    name: f.name,
    reason: `Tipo no compatible (${f.type || 'desconocido'})`,
  }))

  if (images.length > 0) {
    const result = await importImages(images, onProgress)
    if (result.asset) assets.push(result.asset)
    skipped.push(...result.skipped)
  }
  for (const file of videos) {
    const asset = await importVideo(file)
    if (asset) assets.push(asset)
    else skipped.push({ name: file.name, reason: 'El navegador no pudo decodificar este video' })
  }
  for (const file of audios) {
    const asset = await importAudio(file)
    if (asset) assets.push(asset)
    else skipped.push({ name: file.name, reason: 'El navegador no pudo decodificar este audio' })
  }

  return { assets, skipped }
}
