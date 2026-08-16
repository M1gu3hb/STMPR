/**
 * Still-image exports: the current frame as PNG, or a frame range as a zip of
 * numbered PNGs (the interchange format every other editor accepts).
 */

import { BlobReader, BlobWriter, ZipWriter } from '@zip.js/zip.js'
import type { Project } from '../state/types.ts'
import { prepareFrame, renderFrame } from '../player/compositor.ts'
import { drawExportFrame, type ExportFit, type ExportRange } from './exportGeometry.ts'
import { projectDuration } from '../state/store.ts'

export interface PngOptions {
  /** Output size; defaults to the project's. */
  width?: number
  height?: number
  fit?: ExportFit
  /** 'transparent' keeps PNG alpha (the natural default for stills). */
  background?: string
}

function renderToBlob(project: Project, time: number, options: PngOptions = {}): Promise<Blob | null> {
  const compose = document.createElement('canvas')
  compose.width = project.width
  compose.height = project.height
  const cctx = compose.getContext('2d')
  if (!cctx) return Promise.resolve(null)
  renderFrame(cctx, project, time, { exact: true })

  const outW = options.width ?? project.width
  const outH = options.height ?? project.height
  const out = document.createElement('canvas')
  out.width = outW
  out.height = outH
  const octx = out.getContext('2d')
  if (!octx) return Promise.resolve(null)
  octx.imageSmoothingQuality = 'high'
  drawExportFrame(octx, compose, outW, outH, options.fit ?? 'contain', options.background ?? '#000000')
  return new Promise((resolve) => out.toBlob(resolve, 'image/png'))
}

/** Renders the frame at `time` as a PNG blob at the chosen resolution/fit. */
export async function exportFramePng(
  project: Project,
  time: number,
  options: PngOptions = {},
): Promise<Blob | null> {
  // Same rule as the video exporter: prepare in the mode we render in.
  await prepareFrame(project, time, { exact: true })
  return renderToBlob(project, time, options)
}

export interface PngSequenceHandle {
  promise: Promise<Blob>
  cancel: () => void
}

/** Renders the whole project as numbered PNGs inside a zip, with progress. */
export function exportPngSequence(
  project: Project,
  fps: number,
  onProgress: (done: number, total: number) => void,
  options: PngOptions & { range?: ExportRange } = {},
): PngSequenceHandle {
  let cancelled = false

  const promise = (async () => {
    const projectDur = projectDuration(project)
    if (projectDur <= 0) throw new Error('El proyecto está vacío: no hay frames que exportar.')
    const range = options.range ?? { start: 0, end: projectDur }
    const duration = Math.max(0.05, range.end - range.start)

    const total = Math.max(1, Math.round(duration * fps))
    const writer = new ZipWriter(new BlobWriter('application/zip'))
    const digits = String(total).length

    try {
      for (let i = 0; i < total; i++) {
        if (cancelled) throw new Error('Exportación cancelada.')
        const t = range.start + i / fps
        await prepareFrame(project, t, { exact: true })
        const blob = await renderToBlob(project, t, options)
        if (!blob) continue
        await writer.add(`frame_${String(i + 1).padStart(digits, '0')}.png`, new BlobReader(blob))
        onProgress(i + 1, total)
      }
      return await writer.close()
    } catch (error) {
      try {
        await writer.close()
      } catch {
        /* original error wins */
      }
      throw error
    }
  })()

  return { promise, cancel: () => (cancelled = true) }
}
