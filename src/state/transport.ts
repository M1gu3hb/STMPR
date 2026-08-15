/**
 * Playback transport, kept separate from the main store.
 *
 * The playhead moves every animation frame. Holding it in the project store would
 * re-render every subscriber ~60 times a second, so it lives here with a minimal
 * subscription API — only the few leaf components that display time subscribe.
 */

import { useSyncExternalStore } from 'react'

type Listener = () => void

let time = 0
let playing = false
const listeners = new Set<Listener>()

function emit() {
  listeners.forEach((l) => l())
}

function subscribe(listener: Listener) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const transport = {
  getTime: () => time,
  isPlaying: () => playing,
  subscribe,

  setTime(next: number) {
    const clamped = Math.max(0, next)
    if (clamped === time) return
    time = clamped
    emit()
  },

  setPlaying(next: boolean) {
    if (next === playing) return
    playing = next
    emit()
  },
}

/** Subscribe a component to the playhead position. */
export function useTime(): number {
  return useSyncExternalStore(subscribe, transport.getTime, transport.getTime)
}

/** Subscribe a component to play/pause state. */
export function useIsPlaying(): boolean {
  return useSyncExternalStore(subscribe, transport.isPlaying, transport.isPlaying)
}
