/**
 * Still-image exports: the current frame as PNG, or a frame range as a zip of
 * numbered PNGs (the interchange format every other editor accepts).
 */

import { BlobReader, BlobWriter, ZipWriter } from '@zip.js/zip.js'
import type { Project } from '../state/types.ts'
import { prepareFrame, renderFrame } from '../player/compositor.ts'
import { projectDuration } from '../state/store.ts'

function renderToBlob(project: Project, time: number): Promise<Blob | null> {
  const canvas = document.createElement('canvas')
  canvas.width = project.width
  canvas.height = project.height
  const ctx = canvas.getContext('2d')
  if (!ctx) return Promise.resolve(null)
  renderFrame(ctx, project, time, { exact: true })
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
}

/** Renders the frame at `time` as a PNG blob. */
export async function exportFramePng(project: Project, time: number): Promise<Blob | null> {
  // Same rule as the video exporter: prepare in the mode we render in.
  await prepareFrame(project, time, { exact: true })
  return renderToBlob(project, time)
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
): PngSequenceHandle {
  let cancelled = false

  const promise = (async () => {
    const duration = projectDuration(project)
    if (duration <= 0) throw new Error('El proyecto está vacío: no hay frames que exportar.')

    const total = Math.max(1, Math.round(duration * fps))
    const writer = new ZipWriter(new BlobWriter('application/zip'))
    const digits = String(total).length

    for (let i = 0; i < total; i++) {
      if (cancelled) throw new Error('Exportación cancelada.')
      const t = i / fps
      await prepareFrame(project, t, { exact: true })
      const blob = await renderToBlob(project, t)
      if (!blob) continue
      await writer.add(`frame_${String(i + 1).padStart(digits, '0')}.png`, new BlobReader(blob))
      onProgress(i + 1, total)
    }

    return writer.close()
  })()

  return { promise, cancel: () => (cancelled = true) }
}
