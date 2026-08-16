/**
 * Video export.
 *
 * Uses MediaRecorder over a canvas capture stream plus the audio graph's export tap.
 * This runs entirely in the browser — no ffmpeg.wasm download, no server, nothing that
 * Vercel could not host as static files.
 *
 * Recording is real time by necessity: audio cannot be captured faster than it plays.
 * A ten-second film takes ten seconds to export, and the caller shows progress.
 *
 * Container: MP4 when the browser can record it (Chrome 126+ and Safari can), WebM
 * otherwise. Both open in any modern player and re-encode cleanly in any NLE.
 */

import type { Project } from '../state/types.ts'
import { renderFrame } from '../player/compositor.ts'
import { drawExportFrame, type ExportFit, type ExportRange } from './exportGeometry.ts'
import { getExportStream, resumeAudio, scheduleProject, stopAllAudio } from '../audio/engine.ts'
import { projectDuration } from '../state/store.ts'

export type ExportQuality = 'normal' | 'high'

export interface ExportSettings {
  width: number
  height: number
  fps: number
  quality: ExportQuality
  /** How the project frame maps into the output canvas. */
  fit: ExportFit
  /** Colour behind 'contain' bars. MediaRecorder cannot encode transparency. */
  background: string
  /** Project-time export window. */
  range: ExportRange
}

export interface ExportResult {
  blob: Blob
  extension: string
  mimeType: string
}

const MIME_CANDIDATES = [
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4;codecs=avc1,mp4a',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
]

export interface SupportedFormat {
  mimeType: string
  extension: string
  /** True when the browser can write a real MP4 container. */
  isMp4: boolean
}

/** Picks the best container this browser can actually record. */
export function detectFormat(): SupportedFormat | null {
  if (typeof MediaRecorder === 'undefined') return null
  for (const mimeType of MIME_CANDIDATES) {
    if (MediaRecorder.isTypeSupported(mimeType)) {
      const isMp4 = mimeType.startsWith('video/mp4')
      return { mimeType, extension: isMp4 ? 'mp4' : 'webm', isMp4 }
    }
  }
  return null
}

function bitrateFor(settings: ExportSettings): number {
  const pixels = settings.width * settings.height
  // Roughly 0.09 bits per pixel per frame at normal quality.
  const perFrame = pixels * (settings.quality === 'high' ? 0.16 : 0.09)
  return Math.round(Math.min(48_000_000, Math.max(2_000_000, perFrame * settings.fps)))
}

export interface ExportHandle {
  promise: Promise<ExportResult>
  cancel: () => void
}

/**
 * Renders and records the whole project.
 * `onProgress` receives 0..1.
 */
export function exportVideo(
  project: Project,
  settings: ExportSettings,
  onProgress: (progress: number) => void,
): ExportHandle {
  let cancelled = false
  let recorder: MediaRecorder | null = null

  const cancel = () => {
    cancelled = true
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop()
      } catch {
        /* already stopping */
      }
    }
    stopAllAudio()
  }

  const promise = (async (): Promise<ExportResult> => {
    const format = detectFormat()
    if (!format) {
      throw new Error(
        'Este navegador no permite grabar vídeo desde la web. Prueba con Chrome, Edge o Safari recientes.',
      )
    }

    const projectDur = projectDuration(project)
    const range = settings.range
    const duration = Math.max(0.05, Math.min(range.end, projectDur) - range.start)

    // Compose at project resolution, then scale — so the export is pixel-identical to
    // the preview rather than re-laying-out text and effects at a different size.
    const compose = document.createElement('canvas')
    compose.width = project.width
    compose.height = project.height
    const composeCtx = compose.getContext('2d')

    const output = document.createElement('canvas')
    output.width = settings.width
    output.height = settings.height
    const outCtx = output.getContext('2d')

    if (!composeCtx || !outCtx) throw new Error('No se pudo preparar el lienzo de exportación.')
    outCtx.imageSmoothingQuality = 'high'

    await resumeAudio()

    const stream = output.captureStream(settings.fps)
    const audioStream = getExportStream()
    for (const track of audioStream.getAudioTracks()) stream.addTrack(track)

    recorder = new MediaRecorder(stream, {
      mimeType: format.mimeType,
      videoBitsPerSecond: bitrateFor(settings),
      audioBitsPerSecond: 128_000,
    })

    const chunks: Blob[] = []
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) chunks.push(event.data)
    }

    const finished = new Promise<void>((resolve, reject) => {
      recorder!.onstop = () => resolve()
      recorder!.onerror = () => reject(new Error('La grabación falló a mitad de la exportación.'))
    })

    recorder.start(250)
    stopAllAudio()
    scheduleProject(project, range.start)

    const startedAt = performance.now()

    await new Promise<void>((resolve) => {
      const tick = () => {
        if (cancelled) {
          resolve()
          return
        }
        const elapsed = (performance.now() - startedAt) / 1000
        const time = range.start + Math.min(elapsed, duration)

        renderFrame(composeCtx, project, time, { playing: true })
        drawExportFrame(outCtx, compose, settings.width, settings.height, settings.fit, settings.background)
        onProgress(Math.min(1, (time - range.start) / duration))

        if (elapsed >= duration) {
          resolve()
          return
        }
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })

    stopAllAudio()
    // Let the last frames and audio flush into the container.
    await new Promise((r) => setTimeout(r, 220))
    if (recorder.state !== 'inactive') recorder.stop()
    await finished

    for (const track of stream.getVideoTracks()) track.stop()

    if (cancelled) throw new Error('Exportación cancelada.')

    return {
      blob: new Blob(chunks, { type: format.mimeType }),
      extension: format.extension,
      mimeType: format.mimeType,
    }
  })()

  return { promise, cancel }
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  // Give the browser a moment to start the download before releasing the URL.
  setTimeout(() => URL.revokeObjectURL(url), 4000)
}

export function safeFilename(name: string): string {
  return (
    name
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-zA-Z0-9-_ ]/g, '')
      .trim()
      .replace(/\s+/g, '-')
      .toLowerCase() || 'stopmotion'
  )
}
