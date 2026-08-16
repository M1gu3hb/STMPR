/**
 * Shared export geometry and budgeting.
 *
 * Both exporters (WebCodecs and the MediaRecorder fallback), the PNG paths and
 * the modal use these helpers, so "contain with black bars", "cover", "stretch",
 * the export range and the memory estimate mean exactly the same thing
 * everywhere. The old behaviour stretched 16:9 projects into vertical presets —
 * a silent distortion this module removes.
 */

import type { Project } from '../state/types.ts'

export type ExportFit = 'contain' | 'cover' | 'stretch'

export interface ExportRect {
  dx: number
  dy: number
  dw: number
  dh: number
}

/** Where the project frame lands inside the output canvas for a given fit. */
export function fitRect(
  srcW: number,
  srcH: number,
  outW: number,
  outH: number,
  fit: ExportFit,
): ExportRect {
  if (fit === 'stretch') return { dx: 0, dy: 0, dw: outW, dh: outH }
  const factor =
    fit === 'contain' ? Math.min(outW / srcW, outH / srcH) : Math.max(outW / srcW, outH / srcH)
  const dw = srcW * factor
  const dh = srcH * factor
  return { dx: (outW - dw) / 2, dy: (outH - dh) / 2, dw, dh }
}

/**
 * Paints one export frame: background (or transparency), then the composed
 * project frame fitted into the output.
 */
export function drawExportFrame(
  outCtx: CanvasRenderingContext2D,
  compose: HTMLCanvasElement,
  outW: number,
  outH: number,
  fit: ExportFit,
  background: string,
) {
  outCtx.clearRect(0, 0, outW, outH)
  if (background !== 'transparent') {
    outCtx.fillStyle = background
    outCtx.fillRect(0, 0, outW, outH)
  }
  const rect = fitRect(compose.width, compose.height, outW, outH, fit)
  outCtx.drawImage(compose, rect.dx, rect.dy, rect.dw, rect.dh)
}

export interface ExportRange {
  /** Seconds, project time. */
  start: number
  end: number
}

/** Clamps a requested range into the project and guards against inversions. */
export function normaliseRange(
  project: Project,
  duration: number,
  useWorkArea: boolean,
): ExportRange {
  if (!useWorkArea || project.inPoint === undefined || project.outPoint === undefined) {
    return { start: 0, end: duration }
  }
  const start = Math.max(0, Math.min(project.inPoint, duration))
  const end = Math.max(start + 0.05, Math.min(project.outPoint, duration))
  return { start, end }
}

export interface MemoryEstimate {
  bytes: number
  /** Human string, e.g. "412 MB". */
  label: string
  /** Advisory threshold crossed (still exportable). */
  warn: boolean
  /** Hard threshold crossed (refuse, suggest streaming/lower settings). */
  reject: boolean
}

/**
 * Rough peak-memory estimate for an export. Working canvases + offline audio mix
 * + encoder queue + (when not streaming to disk) the finished file buffered in
 * memory. Deliberately pessimistic: running out of memory mid-export loses work.
 */
export function estimateExportMemory(options: {
  projectWidth: number
  projectHeight: number
  outWidth: number
  outHeight: number
  seconds: number
  fps: number
  bitrate: number
  includeAudio: boolean
  streaming: boolean
}): MemoryEstimate {
  const canvases = (options.projectWidth * options.projectHeight + options.outWidth * options.outHeight) * 4 * 2
  const audio = options.includeAudio ? Math.ceil(options.seconds) * 48000 * 2 * 4 : 0
  const encoderQueue = options.outWidth * options.outHeight * 4 * 8
  const file = options.streaming ? 0 : (options.bitrate / 8) * options.seconds * 1.15
  const bytes = canvases + audio + encoderQueue + file

  const mb = bytes / (1024 * 1024)
  const label = mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`
  return {
    bytes,
    label,
    warn: bytes > 800 * 1024 * 1024,
    reject: bytes > 3 * 1024 * 1024 * 1024,
  }
}
