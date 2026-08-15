/**
 * Runtime thumbnail store, keyed by blobId (frame thumbs) or assetId (bin thumbs).
 *
 * Thumbnails are small JPEG data URLs. They are kept out of the project model on
 * purpose: undo/redo snapshots the project, and dragging sliders should not copy
 * kilobytes of image data per keystroke. Persistence mirrors this map in IndexedDB
 * and refills it on load; a resolver handles cache misses after a reload.
 */

import { useSyncExternalStore } from 'react'

const thumbs = new Map<string, string>()
const listeners = new Set<() => void>()
const missing = new Set<string>()

let thumbResolver: ((key: string) => Promise<string | null>) | null = null

function emit() {
  listeners.forEach((l) => l())
}

export const thumbnailStore = {
  set(key: string, dataUrl: string) {
    thumbs.set(key, dataUrl)
    missing.delete(key)
    emit()
  },

  get(key: string | undefined): string | undefined {
    return key ? thumbs.get(key) : undefined
  },

  delete(key: string) {
    thumbs.delete(key)
    emit()
  },

  setResolver(resolver: (key: string) => Promise<string | null>) {
    thumbResolver = resolver
  },

  /** Sync read that falls back to an async resolve (post-reload path). */
  read(key: string | undefined): string | undefined {
    if (!key) return undefined
    const hit = thumbs.get(key)
    if (hit) return hit
    if (thumbResolver && !missing.has(key)) {
      missing.add(key)
      void thumbResolver(key).then((dataUrl) => {
        if (dataUrl) {
          thumbs.set(key, dataUrl)
          missing.delete(key)
          emit()
        }
      })
    }
    return undefined
  },
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** React hook — re-renders when the requested thumbnail arrives. */
export function useThumbnail(key: string | undefined): string | undefined {
  return useSyncExternalStore(
    subscribe,
    () => thumbnailStore.read(key),
    () => undefined,
  )
}

export const THUMB_W = 192
export const THUMB_H = 108

/** Renders a small cover-fit JPEG thumbnail from any drawable source. */
export function makeThumbnail(
  source: CanvasImageSource,
  sw: number,
  sh: number,
  w = THUMB_W,
  h = THUMB_H,
): string {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d')
  if (!ctx || !sw || !sh) return ''
  ctx.fillStyle = '#0d0d14'
  ctx.fillRect(0, 0, w, h)
  const scale = Math.max(w / sw, h / sh)
  ctx.drawImage(source, (w - sw * scale) / 2, (h - sh * scale) / 2, sw * scale, sh * scale)
  try {
    return c.toDataURL('image/jpeg', 0.72)
  } catch {
    return ''
  }
}
