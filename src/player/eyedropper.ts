/**
 * Preview eyedropper — pick the chroma key colour straight off the image.
 *
 * A panel arms the eyedropper with a callback; the preview canvas checks on click,
 * samples the composited pixel under the cursor, and delivers it. Sampling the
 * *composited* frame is deliberate: the user picks exactly the colour they see.
 */

import { useSyncExternalStore } from 'react'

type PickHandler = (hexColor: string) => void

let activeHandler: PickHandler | null = null
const listeners = new Set<() => void>()

function emit() {
  listeners.forEach((l) => l())
}

export function beginEyedropper(onPick: PickHandler) {
  activeHandler = onPick
  emit()
}

export function cancelEyedropper() {
  activeHandler = null
  emit()
}

export function eyedropperActive(): boolean {
  return activeHandler !== null
}

export function useEyedropperActive(): boolean {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    () => activeHandler !== null,
    () => false,
  )
}

/**
 * Called by the preview canvas on click. Returns true when the click was consumed
 * by an armed eyedropper.
 */
export function handleCanvasPick(
  canvas: HTMLCanvasElement,
  clientX: number,
  clientY: number,
): boolean {
  if (!activeHandler) return false
  const handler = activeHandler
  activeHandler = null
  emit()

  const rect = canvas.getBoundingClientRect()
  const x = Math.floor(((clientX - rect.left) / rect.width) * canvas.width)
  const y = Math.floor(((clientY - rect.top) / rect.height) * canvas.height)
  const ctx = canvas.getContext('2d')
  if (!ctx) return true
  try {
    const [r, g, b] = ctx.getImageData(
      Math.max(0, Math.min(canvas.width - 1, x)),
      Math.max(0, Math.min(canvas.height - 1, y)),
      1,
      1,
    ).data
    handler(`#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`)
  } catch {
    /* tainted canvas — nothing to pick */
  }
  return true
}
