/**
 * Playback engine: drives the render loop and keeps audio in step with the playhead.
 *
 * Rendering only happens when something actually changed — while paused and untouched,
 * the loop costs nothing. Playback time comes from the wall clock rather than
 * accumulating frame deltas, so a dropped frame never makes the film drift out of sync
 * with its audio.
 */

import { useEffect, useRef } from 'react'
import { useStore, projectDuration } from '../state/store.ts'
import { transport } from '../state/transport.ts'
import { pauseAllVideos, prefetchAround, renderFrame } from './compositor.ts'
import { onFrameDecoded } from '../media/assetRegistry.ts'
import { onVideoFrameDecoded } from '../media/videoDecoder.ts'
import { resumeAudio, scheduleProject, stopAllAudio } from '../audio/engine.ts'

export function usePlaybackEngine(canvasRef: React.RefObject<HTMLCanvasElement | null>) {
  const dirtyRef = useRef(true)
  const playStartRef = useRef({ wall: 0, time: 0 })

  useEffect(() => {
    // Any store change (a clip moved, a parameter tweaked) invalidates the frame,
    // and so does a lazily-decoded still arriving from IndexedDB.
    const unsubStore = useStore.subscribe(() => {
      dirtyRef.current = true
    })
    const unsubTransport = transport.subscribe(() => {
      dirtyRef.current = true
    })
    const unsubDecoded = onFrameDecoded(() => {
      dirtyRef.current = true
    })
    // Video frames decode asynchronously too; without this a scrub lands on a
    // black frame and stays there until something else happens to invalidate it.
    const unsubVideo = onVideoFrameDecoded(() => {
      dirtyRef.current = true
    })
    return () => {
      unsubStore()
      unsubTransport()
      unsubDecoded()
      unsubVideo()
    }
  }, [])

  useEffect(() => {
    let raf = 0
    let lastPlaying = false

    const loop = () => {
      raf = requestAnimationFrame(loop)

      const state = useStore.getState()
      const { project } = state
      const playing = transport.isPlaying()
      const duration = projectDuration(project)

      if (playing && !lastPlaying) {
        // Starting: anchor the wall clock and schedule everything from here.
        playStartRef.current = { wall: performance.now(), time: transport.getTime() }
        void resumeAudio()
        stopAllAudio()
        scheduleProject(project, transport.getTime())
      }
      if (!playing && lastPlaying) {
        stopAllAudio()
        pauseAllVideos(project)
      }
      lastPlaying = playing

      if (playing) {
        const elapsed = (performance.now() - playStartRef.current.wall) / 1000
        const next = playStartRef.current.time + elapsed

        // Loop playback: wrap inside the work area (in/out) when set, else the
        // whole film. Audio is rescheduled from the loop start on each wrap.
        const loop = state.loopPlayback
        const loopStart = project.inPoint ?? 0
        const loopEnd = Math.min(project.outPoint ?? duration, duration)

        if (loop && loopEnd > loopStart + 0.05 && next >= loopEnd) {
          playStartRef.current = { wall: performance.now(), time: loopStart }
          transport.setTime(loopStart)
          stopAllAudio()
          scheduleProject(project, loopStart)
        } else if (next >= duration) {
          if (loop && duration > 0.05) {
            playStartRef.current = { wall: performance.now(), time: 0 }
            transport.setTime(0)
            stopAllAudio()
            scheduleProject(project, 0)
          } else {
            transport.setTime(duration)
            transport.setPlaying(false)
          }
        } else {
          transport.setTime(next)
          // Keep the next second of stills warm so playback never shows holes.
          prefetchAround(project, next)
        }
      }

      if (!dirtyRef.current && !playing) return
      dirtyRef.current = false

      const canvas = canvasRef.current
      if (!canvas) return
      if (canvas.width !== project.width || canvas.height !== project.height) {
        canvas.width = project.width
        canvas.height = project.height
      }
      const ctx = canvas.getContext('2d')
      if (!ctx) return

      renderFrame(ctx, project, transport.getTime(), { playing })
    }

    raf = requestAnimationFrame(loop)
    return () => {
      cancelAnimationFrame(raf)
      stopAllAudio()
    }
  }, [canvasRef])
}

/** Play/pause helpers shared by the transport bar and keyboard shortcuts. */
export function togglePlayback() {
  const playing = transport.isPlaying()
  if (playing) {
    transport.setPlaying(false)
    return
  }
  const duration = projectDuration(useStore.getState().project)
  // Restarting from the end is what everyone expects when they hit play again.
  if (transport.getTime() >= duration - 0.02) transport.setTime(0)
  void resumeAudio()
  transport.setPlaying(true)
}

export function seekTo(time: number) {
  const duration = projectDuration(useStore.getState().project)
  transport.setPlaying(false)
  transport.setTime(Math.max(0, Math.min(duration, time)))
}

export function stepFrames(frames: number) {
  const { project } = useStore.getState()
  // Quantise to the frame grid: repeated stepping must land exactly on frame
  // boundaries instead of accumulating floating-point drift (24 × 1/12 ≠ 2.0).
  const index = Math.round(transport.getTime() * project.fps)
  seekTo((index + frames) / project.fps)
}
