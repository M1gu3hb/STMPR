/**
 * WebCodecs export backend (mediabunny).
 *
 * Renders every frame at its exact timestamp through the shared `renderFrame`
 * compositor, feeds it to a hardware/software encoder via mediabunny, mixes the
 * audio offline and multiplexes both — faster than real time on any machine with a
 * working encoder, and with a genuine MP4 or WebM container (never a renamed file).
 *
 * The exported file is validated by re-parsing it with mediabunny before it is
 * handed to the user.
 */

import {
  ALL_FORMATS,
  AudioBufferSource,
  BlobSource,
  BufferTarget,
  CanvasSource,
  Input,
  Mp4OutputFormat,
  Output,
  StreamTarget,
  WebMOutputFormat,
  canEncodeAudio,
  canEncodeVideo,
  type AudioCodec,
  type StreamTargetChunk,
  type VideoCodec,
} from 'mediabunny'
import { drawExportFrame, type ExportFit, type ExportRange } from './exportGeometry.ts'
import type { Project } from '../state/types.ts'
import { prepareFrame, renderFrame } from '../player/compositor.ts'
import { renderAudioMix } from './audioMixdown.ts'
import { audibleClips } from '../audio/engine.ts'
import { projectDuration } from '../state/store.ts'

/** True when the project has anything that would produce sound. */
export function hasAudibleContent(project: Project): boolean {
  return audibleClips(project).some((c) => c.duration > 0.01)
}

export type ExportPhase = 'preparando' | 'renderizando' | 'mezclando' | 'codificando' | 'finalizando'

export interface WebCodecsProgress {
  phase: ExportPhase
  /** 0..1 within the whole export. */
  progress: number
}

export interface WebCodecsSettings {
  width: number
  height: number
  fps: number
  bitrate: number
  includeAudio: boolean
  /** How the project frame maps into the output canvas. */
  fit: ExportFit
  /** CSS colour painted behind 'contain' bars, or 'transparent' (alpha only). */
  background: string
  /** Encode VP9 alpha side data into WebM (transparent video). */
  alpha: boolean
  /** Project-time export window; timestamps in the file start at zero. */
  range: ExportRange
  /** Stream the container straight to disk instead of buffering it in memory. */
  streamHandle?: FileSystemFileHandle
}

export interface WebCodecsResult {
  blob: Blob
  extension: string
  mimeType: string
  /** True when the file was written directly to disk via File System Access. */
  streamedToDisk: boolean
  /** Post-encode validation read back from the container. */
  validated: { duration: number; width: number; height: number; hasAudio: boolean }
}

interface CodecPlan {
  container: 'mp4' | 'webm'
  video: VideoCodec
  audio: AudioCodec
}

/**
 * Preference order per the mission: MP4 H.264+AAC, then VP9, then VP8.
 *
 * `needsAudio` matters: a silent export must not be refused because the browser
 * lacks an *audio* encoder it will never use. `alpha` restricts the plan to WebM
 * (VP9 side-data transparency), which is the only combination that can actually
 * deliver a transparent file.
 */
async function planCodecs(needsAudio: boolean, alpha = false): Promise<CodecPlan | null> {
  if (typeof VideoEncoder === 'undefined') return null
  const candidates: CodecPlan[] = alpha
    ? [{ container: 'webm', video: 'vp9', audio: 'opus' }]
    : [
        { container: 'mp4', video: 'avc', audio: 'aac' },
        { container: 'webm', video: 'vp9', audio: 'opus' },
        { container: 'webm', video: 'vp8', audio: 'opus' },
      ]
  for (const plan of candidates) {
    try {
      if (!(await canEncodeVideo(plan.video, alpha ? { alpha: 'keep' } : undefined))) continue
      if (needsAudio && !(await canEncodeAudio(plan.audio))) continue
      return plan
    } catch {
      continue
    }
  }
  return null
}

/** Null when WebCodecs cannot encode here — the caller falls back to MediaRecorder. */
export async function webCodecsAvailable(needsAudio = true): Promise<CodecPlan | null> {
  try {
    return await planCodecs(needsAudio)
  } catch {
    return null
  }
}

/** True when this browser can produce a REAL transparent WebM via mediabunny. */
export async function alphaExportAvailable(): Promise<boolean> {
  try {
    return (await planCodecs(false, true)) !== null
  } catch {
    return false
  }
}

export interface WebCodecsHandle {
  promise: Promise<WebCodecsResult>
  cancel: () => void
}

export function exportWithWebCodecs(
  project: Project,
  settings: WebCodecsSettings,
  onProgress: (p: WebCodecsProgress) => void,
): WebCodecsHandle {
  let cancelled = false
  let output: Output | null = null
  let writable: FileSystemWritableFileStream | null = null

  const cancel = () => {
    cancelled = true
    if (output && output.state !== 'finalized' && output.state !== 'canceled') {
      void output.cancel().catch(() => {})
    }
    if (writable) {
      void writable.abort().catch(() => undefined)
      writable = null
    }
  }

  const promise = (async (): Promise<WebCodecsResult> => {
    onProgress({ phase: 'preparando', progress: 0 })

    const projectDur = projectDuration(project)
    if (projectDur <= 0) throw Error_empty()
    const range = settings.range
    const duration = Math.max(0.05, range.end - range.start)

    // Decide the audio question first: a silent export must not demand an audio
    // encoder, and the container plan depends on the answer.
    const wantsAudio = settings.includeAudio && hasAudibleContent(project)
    const plan = await planCodecs(wantsAudio, settings.alpha)
    if (!plan) {
      throw new Error(
        settings.alpha
          ? 'Este navegador no puede codificar WebM VP9 con transparencia.'
          : 'Este navegador no dispone de codificadores WebCodecs compatibles.',
      )
    }

    const totalFrames = Math.max(1, Math.round(duration * settings.fps))

    // Compose at project resolution, then fit into the output — identical to the
    // preview path plus the shared fit/background geometry.
    const compose = document.createElement('canvas')
    compose.width = project.width
    compose.height = project.height
    const composeCtx = compose.getContext('2d')
    const outCanvas = document.createElement('canvas')
    outCanvas.width = settings.width
    outCanvas.height = settings.height
    const outCtx = outCanvas.getContext('2d')
    if (!composeCtx || !outCtx) throw new Error('No se pudo preparar el lienzo de exportación.')
    outCtx.imageSmoothingQuality = 'high'

    // ---- audio mixdown (offline, before encoding starts) ------------------
    let mix: AudioBuffer | null = null
    if (wantsAudio) {
      onProgress({ phase: 'mezclando', progress: 0.02 })
      mix = await renderAudioMix(project, projectDur, 48000, range)
    }

    if (cancelled) throw new Error('Exportación cancelada.')

    // ---- container + tracks ----------------------------------------------
    const format = plan.container === 'mp4' ? new Mp4OutputFormat() : new WebMOutputFormat()

    // Streaming writes positioned chunks straight into the picked file, so a long
    // 4K export never holds the whole container in memory.
    writable = settings.streamHandle ? await settings.streamHandle.createWritable() : null
    const target = writable
      ? new StreamTarget(writable as unknown as WritableStream<StreamTargetChunk>)
      : new BufferTarget()
    output = new Output({ format, target })

    const videoSource = new CanvasSource(outCanvas, {
      codec: plan.video,
      bitrate: settings.bitrate,
      ...(settings.alpha ? { alpha: 'keep' as const } : {}),
    })
    output.addVideoTrack(videoSource, { frameRate: settings.fps })

    let audioSource: AudioBufferSource | null = null
    if (mix) {
      audioSource = new AudioBufferSource({ codec: plan.audio, bitrate: 160_000 })
      output.addAudioTrack(audioSource)
    }

    await output.start()

    // ---- frame loop -------------------------------------------------------
    const frameDuration = 1 / settings.fps
    for (let i = 0; i < totalFrames; i++) {
      if (cancelled) throw new Error('Exportación cancelada.')
      const t = range.start + i / settings.fps

      // Wait for the exact stills/video frames this timestamp needs, then compose.
      // `exact: true` on BOTH calls: prepareFrame fills the cache renderFrame reads.
      await prepareFrame(project, t, { exact: true })
      renderFrame(composeCtx, project, t, { exact: true })
      drawExportFrame(
        outCtx,
        compose,
        settings.width,
        settings.height,
        settings.fit,
        settings.alpha ? 'transparent' : settings.background,
      )

      // add() applies encoder backpressure — awaiting it keeps memory flat.
      await videoSource.add(i / settings.fps, frameDuration)

      if (i % 5 === 0 || i === totalFrames - 1) {
        onProgress({ phase: 'renderizando', progress: 0.05 + 0.82 * ((i + 1) / totalFrames) })
      }
    }

    if (audioSource && mix) {
      onProgress({ phase: 'codificando', progress: 0.9 })
      await audioSource.add(mix)
    }

    onProgress({ phase: 'finalizando', progress: 0.95 })
    await output.finalize()
    writable = null // finalize() closes the stream

    if (cancelled) throw new Error('Exportación cancelada.')

    // ---- validation: parse what we just wrote -----------------------------
    let blob: Blob
    if (settings.streamHandle) {
      blob = await settings.streamHandle.getFile()
    } else {
      const buffer = (target as BufferTarget).buffer
      if (!buffer || buffer.byteLength === 0) {
        throw new Error('El codificador no produjo datos — exportación fallida.')
      }
      blob = new Blob([buffer], { type: format.mimeType })
    }
    const mimeType = format.mimeType

    const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) })
    try {
      const videoTrack = await input.getPrimaryVideoTrack()
      const audioTrack = await input.getPrimaryAudioTrack()
      const parsedDuration = await input.computeDuration()
      if (!videoTrack) throw new Error('El archivo exportado no contiene pista de vídeo.')
      if (Math.abs(parsedDuration - duration) > Math.max(0.5, duration * 0.1)) {
        throw new Error(
          `La duración exportada (${parsedDuration.toFixed(2)}s) no coincide con el rango (${duration.toFixed(2)}s).`,
        )
      }
      const result: WebCodecsResult = {
        blob,
        extension: format.fileExtension.replace(/^\./, ''),
        mimeType,
        streamedToDisk: Boolean(settings.streamHandle),
        validated: {
          duration: parsedDuration,
          width: videoTrack.displayWidth,
          height: videoTrack.displayHeight,
          hasAudio: Boolean(audioTrack),
        },
      }
      return result
    } finally {
      input.dispose()
    }
  })().finally(() => {
    // Whatever happened, never leave a dangling disk stream behind.
    if (writable) {
      void writable.abort().catch(() => undefined)
      writable = null
    }
  })

  return { promise, cancel }
}

function Error_empty(): Error {
  return new Error('El proyecto está vacío: no hay nada que exportar.')
}

