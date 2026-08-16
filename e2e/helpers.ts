import type { Page } from '@playwright/test'
import type { useStore } from '../src/state/store.ts'

declare global {
  interface Window {
    /** Read-only store hook exposed by main.tsx for tests and debugging. */
    __stmprStore: typeof useStore
    /** The real compositor, for pixel-determinism assertions. */
    __stmprRenderFrame: (
      ctx: CanvasRenderingContext2D,
      project: unknown,
      time: number,
      options?: { exact?: boolean },
    ) => void
  }
}

/** Collects console errors for the no-errors assertion at the end of each flow. */
export function trackErrors(page: Page): string[] {
  const errors: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text())
  })
  page.on('pageerror', (err) => errors.push(`PAGEERROR: ${err.message}`))
  return errors
}

/** Opens the app and dismisses the onboarding tour if it shows. */
export async function openEditor(page: Page) {
  // Production builds expose __stmprStore only when this flag is set before load.
  await page.addInitScript(() => localStorage.setItem('stmpr.e2e', '1'))
  await page.goto('/')
  const start = page.getByRole('button', { name: 'Empezar' })
  try {
    await start.click({ timeout: 5000 })
  } catch {
    /* onboarding already dismissed in this storage state */
  }
  // The demo project registers its assets synchronously; give the first paint a beat.
  await page.waitForTimeout(400)
}

/**
 * Generates `count` numbered PNG frames in-page (green background, moving red
 * square) and returns them as Playwright file payloads. Fixtures are procedural —
 * nothing binary is checked into the repo.
 */
export async function makeFrameFiles(
  page: Page,
  count: number,
  width = 320,
  height = 180,
): Promise<{ name: string; mimeType: string; buffer: Buffer }[]> {
  const dataUrls = await page.evaluate(
    ({ count, width, height }) => {
      const urls: string[] = []
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')!
      for (let i = 0; i < count; i++) {
        ctx.fillStyle = '#00c93c'
        ctx.fillRect(0, 0, width, height)
        ctx.fillStyle = '#c0392b'
        const x = (i / Math.max(1, count - 1)) * (width - 40)
        ctx.fillRect(x, height / 2 - 20, 40, 40)
        ctx.fillStyle = '#ffffff'
        ctx.font = 'bold 24px sans-serif'
        ctx.fillText(String(i + 1), 8, 30)
        urls.push(canvas.toDataURL('image/png'))
      }
      return urls
    },
    { count, width, height },
  )

  return dataUrls.map((url, i) => ({
    // frame2 before frame10 ordering is exercised by the natural-sort import test.
    name: `frame${i + 1}.png`,
    mimeType: 'image/png',
    buffer: Buffer.from(url.split(',')[1], 'base64'),
  }))
}

export interface ProceduralVideo {
  name: string
  mimeType: string
  buffer: Buffer
  /** Seconds of footage actually recorded. */
  seconds: number
}

/**
 * Records a real video file in-page: solid green backdrop, red square travelling
 * left to right, optional synthetic tone on the audio track. Nothing binary lives in
 * the repo and nothing is fetched — the fixture is produced by the browser under test.
 *
 * MediaRecorder records in real time, so `seconds` is wall-clock cost.
 */
export async function makeGreenScreenVideo(
  page: Page,
  options: { seconds?: number; fps?: number; width?: number; height?: number; audio?: boolean } = {},
): Promise<ProceduralVideo> {
  const seconds = options.seconds ?? 2
  const fps = options.fps ?? 15
  const width = options.width ?? 320
  const height = options.height ?? 180
  const audio = options.audio ?? false

  const result = await page.evaluate(
    async ({ seconds, fps, width, height, audio }) => {
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')!

      const stream = canvas.captureStream(fps)

      // A synthetic tone proves embedded audio survives import and export.
      let audioCtx: AudioContext | null = null
      if (audio) {
        audioCtx = new AudioContext()
        const osc = audioCtx.createOscillator()
        osc.frequency.value = 440
        const dest = audioCtx.createMediaStreamDestination()
        const gain = audioCtx.createGain()
        gain.gain.value = 0.3
        osc.connect(gain).connect(dest)
        osc.start()
        for (const track of dest.stream.getAudioTracks()) stream.addTrack(track)
      }

      const mimeType = [
        'video/webm;codecs=vp8,opus',
        'video/webm;codecs=vp9,opus',
        'video/webm',
      ].find((m) => MediaRecorder.isTypeSupported(m))
      if (!mimeType) throw new Error('El navegador no puede grabar WebM')

      const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 1_500_000 })
      const chunks: Blob[] = []
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data)
      }

      const stopped = new Promise<void>((resolve) => {
        recorder.onstop = () => resolve()
      })
      recorder.start(100)

      const startedAt = performance.now()
      await new Promise<void>((resolve) => {
        const draw = () => {
          const elapsed = (performance.now() - startedAt) / 1000
          const progress = Math.min(1, elapsed / seconds)

          ctx.fillStyle = '#00c93c'
          ctx.fillRect(0, 0, width, height)
          ctx.fillStyle = '#d81f26'
          const boxW = Math.round(width * 0.18)
          const x = Math.round(progress * (width - boxW))
          ctx.fillRect(x, Math.round(height / 2 - boxW / 2), boxW, boxW)

          if (elapsed >= seconds) resolve()
          else requestAnimationFrame(draw)
        }
        requestAnimationFrame(draw)
      })

      recorder.stop()
      await stopped
      for (const track of stream.getTracks()) track.stop()
      await audioCtx?.close()

      const blob = new Blob(chunks, { type: mimeType })
      const dataUrl = await new Promise<string>((resolve) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.readAsDataURL(blob)
      })
      return { dataUrl, mimeType }
    },
    { seconds, fps, width, height, audio },
  )

  // NOTE: the recorder MIME contains a comma ("video/webm;codecs=vp8,opus"), so
  // splitting the data URL on "," truncates the payload. Cut at the base64 marker.
  const marker = 'base64,'
  const payload = result.dataUrl.slice(result.dataUrl.indexOf(marker) + marker.length)
  const buffer = Buffer.from(payload, 'base64')
  if (buffer.length < 1024) {
    throw new Error(`La grabación del fixture salió vacía (${buffer.length} bytes)`)
  }

  return { name: 'croma.webm', mimeType: 'video/webm', buffer, seconds }
}

/** Percentage (0..100) of strongly green pixels on the preview canvas. */
export async function greenRatio(page: Page): Promise<number> {
  return page.evaluate(() => {
    const canvas = document.querySelector('main canvas') as HTMLCanvasElement | null
    if (!canvas) return -1
    const ctx = canvas.getContext('2d')!
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
    let green = 0
    let total = 0
    for (let i = 0; i < data.length; i += 4 * 37) {
      total++
      if (data[i + 1] > 110 && data[i + 1] > data[i] * 1.6 && data[i + 1] > data[i + 2] * 1.6) green++
    }
    return (green / total) * 100
  })
}

export interface SampledFrame {
  time: number
  /** 0..100 percentage of strongly green pixels. */
  green: number
  /** 0..100 percentage of strongly red pixels. */
  red: number
  /** Horizontal centre of mass of the red pixels in 0..1, or null when there are none. */
  redX: number | null
  /** 0..100 percentage of fully transparent / black-background pixels. */
  empty: number
}

export interface MediaFileReport {
  duration: number
  width: number
  height: number
  hasAudio: boolean
  frames: SampledFrame[]
}

/**
 * Re-opens an exported file *as a media file* and reports what is really inside:
 * duration, dimensions, whether an audio track decodes, and pixel statistics at the
 * requested timestamps. Checking `size > 50_000` proves nothing; this does.
 */
export async function inspectMediaFile(
  page: Page,
  file: Buffer,
  mimeType: string,
  sampleTimes: number[],
): Promise<MediaFileReport> {
  const base64 = file.toString('base64')
  return page.evaluate(
    async ({ base64, mimeType, sampleTimes }) => {
      const binary = atob(base64)
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
      const blob = new Blob([bytes], { type: mimeType })

      // --- audio: decodeAudioData succeeds only when a decodable track exists ---
      const hasAudio = await (async () => {
        try {
          const ctx = new AudioContext()
          const decoded = await ctx.decodeAudioData(await blob.arrayBuffer())
          const ok = decoded.length > 0 && decoded.duration > 0.05
          await ctx.close()
          return ok
        } catch {
          return false
        }
      })()

      // --- container + visual frames ---
      const url = URL.createObjectURL(blob)
      const video = document.createElement('video')
      video.src = url
      video.muted = true
      video.playsInline = true
      video.preload = 'auto'

      await new Promise<void>((resolve, reject) => {
        video.addEventListener('loadeddata', () => resolve(), { once: true })
        video.addEventListener('error', () => reject(new Error('no se pudo abrir el archivo')), {
          once: true,
        })
        setTimeout(() => reject(new Error('timeout abriendo el archivo')), 20000)
      })

      // WebM from MediaRecorder often reports Infinity until it is fully seeked.
      let duration = video.duration
      if (!Number.isFinite(duration)) {
        await new Promise<void>((resolve) => {
          const onSeeked = () => {
            video.removeEventListener('seeked', onSeeked)
            resolve()
          }
          video.addEventListener('seeked', onSeeked)
          video.currentTime = 1e6
          setTimeout(resolve, 4000)
        })
        duration = Number.isFinite(video.duration) ? video.duration : video.currentTime
      }

      const canvas = document.createElement('canvas')
      canvas.width = video.videoWidth
      canvas.height = video.videoHeight
      const ctx2d = canvas.getContext('2d', { willReadFrequently: true })!

      const frames: {
        time: number
        green: number
        red: number
        redX: number | null
        empty: number
      }[] = []

      for (const requested of sampleTimes) {
        const target = Math.min(requested, Math.max(0, duration - 0.05))
        await new Promise<void>((resolve) => {
          const onSeeked = () => {
            video.removeEventListener('seeked', onSeeked)
            resolve()
          }
          video.addEventListener('seeked', onSeeked)
          video.currentTime = target
          setTimeout(resolve, 4000)
        })

        ctx2d.clearRect(0, 0, canvas.width, canvas.height)
        ctx2d.drawImage(video, 0, 0)
        const { data } = ctx2d.getImageData(0, 0, canvas.width, canvas.height)

        let green = 0
        let red = 0
        let empty = 0
        let total = 0
        let redSumX = 0
        for (let y = 0; y < canvas.height; y += 2) {
          for (let x = 0; x < canvas.width; x += 2) {
            const i = (y * canvas.width + x) * 4
            const r = data[i]
            const g = data[i + 1]
            const b = data[i + 2]
            const a = data[i + 3]
            total++
            if (a < 24 || (r < 22 && g < 22 && b < 22)) empty++
            if (g > 110 && g > r * 1.6 && g > b * 1.6) green++
            if (r > 90 && r > g * 1.7 && r > b * 1.7) {
              red++
              redSumX += x
            }
          }
        }
        frames.push({
          time: target,
          green: (green / total) * 100,
          red: (red / total) * 100,
          redX: red > 0 ? redSumX / red / canvas.width : null,
          empty: (empty / total) * 100,
        })
      }

      URL.revokeObjectURL(url)
      return { duration, width: video.videoWidth, height: video.videoHeight, hasAudio, frames }
    },
    { base64, mimeType, sampleTimes },
  )
}

/**
 * Horizontal centre of mass of the red pixels on the preview canvas, in 0..1.
 * Used to prove a keyed video is actually advancing frame to frame instead of
 * freezing on the first decoded frame.
 */
export async function redCentroid(page: Page): Promise<{ x: number | null; ratio: number }> {
  return page.evaluate(() => {
    const canvas = document.querySelector('main canvas') as HTMLCanvasElement | null
    if (!canvas) return { x: null, ratio: -1 }
    const ctx = canvas.getContext('2d')!
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
    let red = 0
    let total = 0
    let sumX = 0
    for (let y = 0; y < canvas.height; y += 2) {
      for (let x = 0; x < canvas.width; x += 2) {
        const i = (y * canvas.width + x) * 4
        total++
        if (data[i] > 90 && data[i] > data[i + 1] * 1.7 && data[i] > data[i + 2] * 1.7) {
          red++
          sumX += x
        }
      }
    }
    return { x: red > 0 ? sumX / red / canvas.width : null, ratio: (red / total) * 100 }
  })
}

/** Cheap content hash of the preview canvas, to detect frame changes. */
export async function frameHash(page: Page): Promise<number> {
  return page.evaluate(() => {
    const canvas = document.querySelector('main canvas') as HTMLCanvasElement | null
    if (!canvas) return 0
    const ctx = canvas.getContext('2d')!
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
    let h = 0
    for (let i = 0; i < data.length; i += 4 * 313) h = (h * 31 + data[i] + data[i + 1] * 3) | 0
    return h
  })
}
