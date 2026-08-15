/**
 * The "Batalla Stop Motion" demo project.
 *
 * Loaded on first open so the editor is never an empty grid: the timeline already has
 * two shots, a title, effects timed to the punch, and a music bed. Pressing play
 * immediately shows a finished-looking scene.
 *
 * All footage is generated locally (see diorama.ts) — no external URLs to break during
 * a presentation, and nothing to license. It also serves as a deterministic fixture
 * for the E2E tests.
 */

import type { FrameItem, MediaAsset, Project } from '../state/types.ts'
import { assetRegistry, blobStore } from '../media/assetRegistry.ts'
import { makeThumbnail, thumbnailStore } from '../media/thumbnails.ts'
import { emptyProject, uid } from '../state/store.ts'
import {
  makeAudioClip,
  makeEffectClip,
  makeSequenceClip,
  makeTextClip,
} from '../state/factories.ts'
import {
  GREEN_FRAME_COUNT,
  SHOT_IMPACT,
  SHOT_WIDE,
  renderDioramaFrame,
  renderGreenScreenFrame,
} from './diorama.ts'

export const DEMO_WIDE_ID = 'demo-wide'
export const DEMO_IMPACT_ID = 'demo-impact'
export const DEMO_GREEN_ID = 'demo-green'

function demoThumbnail(render: (target: HTMLCanvasElement) => void): string {
  const c = document.createElement('canvas')
  c.width = 192
  c.height = 108
  render(c)
  try {
    return c.toDataURL('image/jpeg', 0.72)
  } catch {
    return ''
  }
}

let registered = false

/**
 * Registers the demo footage as on-demand frame providers plus their thumbnails.
 * Idempotent — safe to call from bootstrap, restore and migration paths.
 */
export function registerDemoAssets(): MediaAsset[] {
  const wide: MediaAsset = {
    id: DEMO_WIDE_ID,
    kind: 'sequence',
    name: 'Escena 01 — Duelo',
    frameCount: SHOT_WIDE.frameCount,
    width: 1280,
    height: 720,
    builtIn: true,
  }

  const impact: MediaAsset = {
    id: DEMO_IMPACT_ID,
    kind: 'sequence',
    name: 'Escena 02 — Impacto',
    frameCount: SHOT_IMPACT.frameCount,
    width: 1280,
    height: 720,
    builtIn: true,
  }

  const green: MediaAsset = {
    id: DEMO_GREEN_ID,
    kind: 'sequence',
    name: 'Figura — Pantalla verde',
    frameCount: GREEN_FRAME_COUNT,
    width: 1280,
    height: 720,
    builtIn: true,
  }

  if (!registered) {
    assetRegistry.setProvider(DEMO_WIDE_ID, {
      frameCount: SHOT_WIDE.frameCount,
      width: 1280,
      height: 720,
      render: (i, target) => renderDioramaFrame(i, target, SHOT_WIDE),
    })
    assetRegistry.setProvider(DEMO_IMPACT_ID, {
      frameCount: SHOT_IMPACT.frameCount,
      width: 1280,
      height: 720,
      render: (i, target) => renderDioramaFrame(i, target, SHOT_IMPACT),
    })
    assetRegistry.setProvider(DEMO_GREEN_ID, {
      frameCount: GREEN_FRAME_COUNT,
      width: 1280,
      height: 720,
      render: renderGreenScreenFrame,
    })
    thumbnailStore.set(DEMO_WIDE_ID, demoThumbnail((c) => renderDioramaFrame(20, c, SHOT_WIDE)))
    thumbnailStore.set(DEMO_IMPACT_ID, demoThumbnail((c) => renderDioramaFrame(6, c, SHOT_IMPACT)))
    thumbnailStore.set(DEMO_GREEN_ID, demoThumbnail((c) => renderGreenScreenFrame(12, c)))
    registered = true
  }

  return [wide, impact, green]
}

/**
 * Converts a provider-based demo sequence into editable FrameItems by rendering each
 * frame to a real blob. This is how the demo footage becomes granularly editable
 * (reorder, holds, delete) exactly like imported photographs.
 */
export async function materializeDemoAsset(assetId: string): Promise<MediaAsset | null> {
  const count = assetRegistry.providerFrameCount(assetId)
  if (count === 0) return null

  const canvas = document.createElement('canvas')
  const frames: FrameItem[] = []
  let width = 0
  let height = 0

  for (let i = 0; i < count; i++) {
    const frame = assetRegistry.getProviderFrame(assetId, i)
    if (!frame) continue
    width = frame.width as number
    height = frame.height as number
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) continue
    ctx.drawImage(frame, 0, 0)

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/png'),
    )
    if (!blob) continue

    const blobId = uid('blob')
    blobStore.put(blobId, blob)
    thumbnailStore.set(blobId, makeThumbnail(canvas, width, height))
    frames.push({ id: uid('frame'), blobId, hold: 1, enabled: true })
  }

  if (frames.length === 0) return null

  const id = uid('asset')
  const asset: MediaAsset = {
    id,
    kind: 'sequence',
    name: 'Copia editable',
    frames,
    frameCount: frames.length,
    width,
    height,
  }
  const cover = thumbnailStore.get(frames[0].blobId)
  if (cover) thumbnailStore.set(id, cover)
  return asset
}

/**
 * Builds the demo timeline.
 *
 * Timings are tied to the animation: the punch lands on master frame 27, which at
 * 12 fps is t = 2.25 s. Impact, shake, flash and the punch sound all sit on that beat.
 */
export function buildDemoProject(fps = 12): Project {
  const project = emptyProject('Batalla Stop Motion')
  project.fps = fps
  project.assets = registerDemoAssets()

  const wideDuration = SHOT_WIDE.frameCount / fps // 4.0 s at 12 fps
  const hit = 27 / fps // 2.25 s — the frame the punch connects
  const impactStart = wideDuration
  const impactDuration = SHOT_IMPACT.frameCount / fps // 2.0 s
  const total = impactStart + impactDuration

  project.clips = [
    // --- VIDEO 1 — Stop Motion ---
    makeSequenceClip({
      assetId: DEMO_WIDE_ID,
      trackId: 'v1',
      start: 0,
      fps,
      ticks: SHOT_WIDE.frameCount,
      name: 'Escena 01 — Duelo',
    }),
    makeSequenceClip({
      assetId: DEMO_IMPACT_ID,
      trackId: 'v1',
      start: impactStart,
      fps,
      ticks: SHOT_IMPACT.frameCount,
      name: 'Escena 02 — Impacto',
    }),

    // --- VIDEO 2 — Overlays (title + closing card) ---
    makeTextClip('title', 'BATALLA\nSTOP MOTION', 'v2', 0.25, { duration: 2 }),
    makeTextClip('cinematic', 'Hecho con StopMotion Studio', 'v2', total - 2, {
      duration: 2,
    }),

    // --- VIDEO 3 — Efectos, timed to the action ---
    makeEffectClip('speed-lines', 'v3', hit - 0.6, { duration: 0.85 }),
    makeEffectClip('impact', 'v3', hit - 0.05, {
      duration: 0.6,
      params: { intensity: 0.95, size: 0.62, color: '#ffd25a', x: 0.66, y: 0.6 },
    }),
    makeEffectClip('camera-shake', 'v3', hit - 0.05, {
      duration: 0.75,
      params: { intensity: 0.7, size: 0.5, color: '#ffffff', x: 0.5, y: 0.5, variant: 'hard' },
    }),
    makeEffectClip('flash', 'v3', hit - 0.05, {
      duration: 0.3,
      params: { intensity: 0.8, size: 0.5, color: '#ffffff', x: 0.5, y: 0.5 },
    }),
    makeEffectClip('explosion', 'v3', impactStart + 0.15, {
      duration: 1.1,
      params: { intensity: 0.9, size: 0.62, color: '#ff8a2b', x: 0.52, y: 0.55 },
    }),
    makeEffectClip('camera-shake', 'v3', impactStart + 0.15, {
      duration: 0.9,
      params: { intensity: 0.6, size: 0.5, color: '#ffffff', x: 0.5, y: 0.5, variant: 'medium' },
    }),
    makeEffectClip('trans-fade', 'v3', total - 0.9, { duration: 0.9 }),

    // --- AUDIO 2 — Efectos ---
    makeAudioClip('whoosh', 'a2', hit - 0.5),
    makeAudioClip('heavy-hit', 'a2', hit - 0.03),
    makeAudioClip('large-explosion', 'a2', impactStart + 0.12),
    makeAudioClip('debris', 'a2', impactStart + 0.45, { volume: 0.6 }),

    // --- AUDIO 1 — Música ---
    makeAudioClip('music-battle', 'a1', 0, {
      duration: total,
      volume: 0.5,
      fadeIn: 0.4,
      fadeOut: 1.2,
    }),
  ]

  return project
}
