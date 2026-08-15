import type { Page } from '@playwright/test'
import type { useStore } from '../src/state/store.ts'

declare global {
  interface Window {
    /** Read-only store hook exposed by main.tsx for tests and debugging. */
    __stmprStore: typeof useStore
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
