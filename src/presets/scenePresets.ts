/**
 * Scene presets — the "complex result, one click" feature.
 *
 * Each preset drops a coordinated bundle of effects and sound onto the timeline at the
 * playhead, already timed relative to each other. This is what lets someone who has
 * only ever used CapCut produce a shot that looks deliberately designed.
 */

import type { Clip } from '../state/types.ts'
import { makeAudioClip, makeEffectClip } from '../state/factories.ts'

export interface ScenePreset {
  id: string
  name: string
  icon: string
  description: string
  /** Short labels shown on the card, describing what gets added. */
  tags: string[]
  /** Total length of the bundle in seconds — used for the timeline hint. */
  duration: number
  build: (start: number) => Clip[]
}

export const SCENE_PRESETS: ScenePreset[] = [
  {
    id: 'anime-battle',
    name: 'Batalla Anime',
    icon: '⚡',
    description: 'Aura, líneas de velocidad, impacto y sacudida sincronizados.',
    tags: ['glow', 'impacto', 'shake', 'speed lines'],
    duration: 1.9,
    build: (start) => [
      makeEffectClip('aura', 'v3', start, {
        duration: 1.6,
        params: { intensity: 0.7, size: 0.5, color: '#7c5cff', x: 0.38, y: 0.55 },
      }),
      makeEffectClip('speed-lines', 'v3', start + 0.35, { duration: 0.9 }),
      makeEffectClip('impact', 'v3', start + 0.9, {
        duration: 0.6,
        params: { intensity: 0.95, size: 0.6, color: '#ffd25a', x: 0.6, y: 0.55 },
      }),
      makeEffectClip('camera-shake', 'v3', start + 0.9, {
        duration: 0.8,
        params: { intensity: 0.8, size: 0.5, color: '#fff', x: 0.5, y: 0.5, variant: 'hard' },
      }),
      makeEffectClip('glow', 'v3', start, {
        duration: 1.9,
        params: { intensity: 0.35, size: 0.5, color: '#fff', x: 0.5, y: 0.5 },
      }),
      makeAudioClip('energy', 'a2', start),
      makeAudioClip('heavy-hit', 'a2', start + 0.92),
    ],
  },
  {
    id: 'cinematic-hit',
    name: 'Golpe cinematográfico',
    icon: '💥',
    description: 'Flash, zoom de golpe, sacudida y sonido de impacto.',
    tags: ['flash', 'shake', 'zoom', 'impact sound'],
    duration: 1.2,
    build: (start) => [
      makeEffectClip('flash', 'v3', start, {
        duration: 0.3,
        params: { intensity: 0.85, size: 0.5, color: '#ffffff', x: 0.5, y: 0.5 },
      }),
      makeEffectClip('punch-zoom', 'v3', start, {
        duration: 0.5,
        params: { intensity: 0.7, size: 0.5, color: '#fff', x: 0.5, y: 0.5 },
      }),
      makeEffectClip('camera-shake', 'v3', start, {
        duration: 0.7,
        params: { intensity: 0.7, size: 0.5, color: '#fff', x: 0.5, y: 0.5, variant: 'medium' },
      }),
      makeEffectClip('rgb-split', 'v3', start, {
        duration: 0.45,
        params: { intensity: 0.5, size: 0.5, color: '#fff', x: 0.5, y: 0.5 },
      }),
      makeEffectClip('vignette', 'v3', start, {
        duration: 1.2,
        params: { intensity: 0.45, size: 0.5, color: '#000', x: 0.5, y: 0.5 },
      }),
      makeAudioClip('slam', 'a2', start),
    ],
  },
  {
    id: 'explosion',
    name: 'Explosión',
    icon: '🔥',
    description: 'Bola de fuego, humo, escombros y sacudida.',
    tags: ['explosion', 'smoke', 'shake', 'sound'],
    duration: 2.4,
    build: (start) => [
      makeEffectClip('explosion', 'v3', start, {
        duration: 1.2,
        params: { intensity: 0.95, size: 0.65, color: '#ff8a2b', x: 0.5, y: 0.55 },
      }),
      makeEffectClip('smoke', 'v3', start + 0.25, {
        duration: 2.1,
        params: { intensity: 0.55, size: 0.6, color: '#9aa0ad', x: 0.5, y: 0.6 },
      }),
      makeEffectClip('sparks', 'v3', start + 0.05, {
        duration: 1,
        params: { intensity: 0.8, size: 0.55, color: '#ffcf5a', x: 0.5, y: 0.55 },
      }),
      makeEffectClip('camera-shake', 'v3', start, {
        duration: 1,
        params: { intensity: 0.9, size: 0.5, color: '#fff', x: 0.5, y: 0.5, variant: 'hard' },
      }),
      makeEffectClip('flash', 'v3', start, {
        duration: 0.35,
        params: { intensity: 0.7, size: 0.5, color: '#ffd9a0', x: 0.5, y: 0.5 },
      }),
      makeAudioClip('large-explosion', 'a2', start),
      makeAudioClip('debris', 'a2', start + 0.35, { volume: 0.6 }),
    ],
  },
  {
    id: 'power-up',
    name: 'Power Up',
    icon: '✨',
    description: 'Aura creciente, partículas, brillo y sonido de carga.',
    tags: ['aura', 'glow', 'partículas', 'sonido'],
    duration: 2.2,
    build: (start) => [
      makeEffectClip('aura', 'v3', start, {
        duration: 2.2,
        params: { intensity: 0.8, size: 0.6, color: '#4dd2ff', x: 0.5, y: 0.55 },
      }),
      makeEffectClip('sparks', 'v3', start + 0.6, {
        duration: 1.4,
        params: { intensity: 0.6, size: 0.45, color: '#9be8ff', x: 0.5, y: 0.6 },
      }),
      makeEffectClip('energy-ball', 'v3', start + 0.9, {
        duration: 1.2,
        params: { intensity: 0.8, size: 0.32, color: '#48e5ff', x: 0.5, y: 0.5 },
      }),
      makeEffectClip('bloom', 'v3', start + 0.4, {
        duration: 1.8,
        params: { intensity: 0.5, size: 0.5, color: '#fff', x: 0.5, y: 0.5 },
      }),
      makeAudioClip('power-up', 'a2', start),
      makeAudioClip('electric', 'a2', start + 1.1, { volume: 0.7 }),
    ],
  },
]
