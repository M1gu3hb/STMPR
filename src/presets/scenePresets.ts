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
  // ---------------- Nuevos (esta iteración) — genéricos y originales ----------------
  {
    id: 'energy-charge',
    name: 'Carga de energía',
    icon: '🔆',
    description: 'El personaje reúne poder: carga, aura y columna de luz.',
    tags: ['beam charge', 'aura', 'flare'],
    duration: 2.6,
    build: (start) => [
      makeEffectClip('beam-charge', 'v3', start, {
        duration: 1.8,
        params: { intensity: 0.8, size: 0.5, color: '#4dd2ff', x: 0.5, y: 0.52 },
      }),
      makeEffectClip('aura', 'v3', start + 0.3, {
        duration: 2.2,
        params: { intensity: 0.55, size: 0.5, color: '#7c5cff', x: 0.5, y: 0.55 },
      }),
      makeEffectClip('transformation-flare', 'v3', start + 1.6, {
        duration: 1,
        params: { intensity: 0.7, size: 0.4, color: '#ffd25a', x: 0.5, y: 0.7 },
      }),
      makeAudioClip('power-up', 'a2', start),
      makeAudioClip('energy', 'a2', start + 1.55),
    ],
  },
  {
    id: 'lightning-strike',
    name: 'Ataque de rayo',
    icon: '🌩️',
    description: 'Rayo dentado, choque cromático y sacudida en el impacto.',
    tags: ['lightning', 'chromatic', 'shake'],
    duration: 1.6,
    build: (start) => [
      makeEffectClip('lightning-arc', 'v3', start, {
        duration: 0.9,
        params: { intensity: 0.9, size: 0.7, color: '#9ecbff', x: 0.35, y: 0.3, variant: 'vertical' },
      }),
      makeEffectClip('chromatic-shock', 'v3', start + 0.25, {
        duration: 0.6,
        params: { intensity: 0.8, size: 0.5, color: '#ffffff', x: 0.5, y: 0.5 },
      }),
      makeEffectClip('camera-shake', 'v3', start + 0.22, {
        duration: 0.7,
        params: { intensity: 0.75, size: 0.5, color: '#fff', x: 0.5, y: 0.5, variant: 'hard' },
      }),
      makeAudioClip('electric', 'a2', start),
      makeAudioClip('heavy-hit', 'a2', start + 0.25),
    ],
  },
  {
    id: 'power-clash',
    name: 'Choque de poderes',
    icon: '⚔️',
    description: 'Dos rayos enfrentados con destello inestable y temblor continuo.',
    tags: ['beam clash', 'shake', 'glow'],
    duration: 2.4,
    build: (start) => [
      makeEffectClip('beam-clash', 'v3', start, {
        duration: 2.4,
        params: { intensity: 0.85, size: 0.5, color: '#4dd2ff', x: 0.5, y: 0.45, variant: 'centro' },
      }),
      makeEffectClip('camera-shake', 'v3', start, {
        duration: 2.4,
        params: { intensity: 0.4, size: 0.5, color: '#fff', x: 0.5, y: 0.5, variant: 'soft' },
      }),
      makeEffectClip('glow', 'v3', start, {
        duration: 2.4,
        params: { intensity: 0.3, size: 0.5, color: '#ffffff', x: 0.5, y: 0.5 },
      }),
      makeAudioClip('beam', 'a2', start),
      makeAudioClip('beam', 'a2', start + 1.15, { volume: 0.8 }),
    ],
  },
  {
    id: 'transformation',
    name: 'Transformación',
    icon: '🌟',
    description: 'Columna de luz, viento y destello final de nueva forma.',
    tags: ['flare', 'vortex', 'flash'],
    duration: 3,
    build: (start) => [
      makeEffectClip('transformation-flare', 'v3', start, {
        duration: 2.4,
        params: { intensity: 0.85, size: 0.6, color: '#ffd25a', x: 0.5, y: 0.72 },
      }),
      makeEffectClip('wind-vortex', 'v3', start + 0.2, {
        duration: 2.2,
        params: { intensity: 0.5, size: 0.6, color: '#ffe9a8', x: 0.5, y: 0.55 },
      }),
      makeEffectClip('flash', 'v3', start + 2.35, {
        duration: 0.5,
        params: { intensity: 0.9, size: 0.5, color: '#ffffff', x: 0.5, y: 0.5 },
      }),
      makeAudioClip('power-up', 'a2', start + 0.1),
      makeAudioClip('energy', 'a2', start + 2.3),
    ],
  },
  {
    id: 'teleport',
    name: 'Teletransportación',
    icon: '🫥',
    description: 'Implosión, destello vertical y residuo de chispas.',
    tags: ['teleport', 'flash'],
    duration: 1.4,
    build: (start) => [
      makeEffectClip('teleport-burst', 'v3', start, {
        duration: 1.1,
        params: { intensity: 0.85, size: 0.5, color: '#a855f7', x: 0.5, y: 0.5 },
      }),
      makeEffectClip('flash', 'v3', start + 0.5, {
        duration: 0.3,
        params: { intensity: 0.7, size: 0.5, color: '#e9d5ff', x: 0.5, y: 0.5 },
      }),
      makeAudioClip('teleport', 'a2', start),
    ],
  },
  {
    id: 'heavy-blow',
    name: 'Golpe fuerte',
    icon: '👊',
    description: 'Viñeta manga, cráter, escombros y zoom de impacto.',
    tags: ['comic', 'crater', 'debris', 'zoom'],
    duration: 1.6,
    build: (start) => [
      makeEffectClip('comic-impact', 'v3', start, {
        duration: 0.45,
        params: { intensity: 0.85, size: 0.5, color: '#ffd25a', x: 0.55, y: 0.45 },
      }),
      makeEffectClip('impact-crater', 'v3', start + 0.1, {
        duration: 1.2,
        params: { intensity: 0.8, size: 0.5, color: '#8a7a66', x: 0.55, y: 0.7 },
      }),
      makeEffectClip('debris-burst', 'v3', start + 0.1, {
        duration: 1.2,
        params: { intensity: 0.8, size: 0.55, color: '#8a7a66', x: 0.55, y: 0.62 },
      }),
      makeEffectClip('punch-zoom', 'v3', start, {
        duration: 0.6,
        params: { intensity: 0.85, size: 0.5, color: '#fff', x: 0.5, y: 0.5 },
      }),
      makeAudioClip('slam', 'a2', start),
    ],
  },
  {
    id: 'big-explosion',
    name: 'Explosión total',
    icon: '💥',
    description: 'Onda de choque, explosión, humo, grieta y sacudida dura.',
    tags: ['shockwave', 'explosion', 'crack'],
    duration: 2.2,
    build: (start) => [
      makeEffectClip('shockwave-ring', 'v3', start, {
        duration: 0.8,
        params: { intensity: 0.9, size: 0.7, color: '#ffd25a', x: 0.5, y: 0.55 },
      }),
      makeEffectClip('explosion', 'v3', start + 0.05, {
        duration: 1.1,
        params: { intensity: 0.95, size: 0.65, color: '#ff8a2b', x: 0.5, y: 0.52 },
      }),
      makeEffectClip('ground-crack', 'v3', start + 0.15, {
        duration: 1.6,
        params: { intensity: 0.85, size: 0.6, color: '#101010', x: 0.5, y: 0.74 },
      }),
      makeEffectClip('smoke', 'v3', start + 0.5, {
        duration: 1.7,
        params: { intensity: 0.6, size: 0.6, color: '#9a9a9a', x: 0.5, y: 0.5 },
      }),
      makeEffectClip('camera-shake', 'v3', start, {
        duration: 1,
        params: { intensity: 0.9, size: 0.5, color: '#fff', x: 0.5, y: 0.5, variant: 'hard' },
      }),
      makeAudioClip('large-explosion', 'a2', start),
    ],
  },
  {
    id: 'hero-entrance',
    name: 'Entrada heroica',
    icon: '🌤️',
    description: 'Rayos de luz, destello y golpe de suelo al aterrizar.',
    tags: ['light rays', 'crater', 'flash'],
    duration: 2.2,
    build: (start) => [
      makeEffectClip('light-rays', 'v3', start, {
        duration: 2.2,
        params: { intensity: 0.6, size: 0.7, color: '#ffe9a8', x: 0.5, y: 0.25 },
      }),
      makeEffectClip('impact-crater', 'v3', start + 0.9, {
        duration: 1.2,
        params: { intensity: 0.75, size: 0.45, color: '#8a7a66', x: 0.5, y: 0.72 },
      }),
      makeEffectClip('flash', 'v3', start + 0.85, {
        duration: 0.35,
        params: { intensity: 0.6, size: 0.5, color: '#ffffff', x: 0.5, y: 0.5 },
      }),
      makeAudioClip('whoosh', 'a2', start + 0.4),
      makeAudioClip('kick', 'a2', start + 0.9),
    ],
  },
  {
    id: 'vanish',
    name: 'Desaparición',
    icon: '💨',
    description: 'Estela residual, ráfaga de viento y silbido de salida.',
    tags: ['afterimage', 'wind'],
    duration: 1.2,
    build: (start) => [
      makeEffectClip('afterimage-trail', 'v3', start, {
        duration: 0.7,
        params: { intensity: 0.8, size: 0.6, color: '#ffffff', x: 0.5, y: 0.5, variant: 'horizontal' },
      }),
      makeEffectClip('dust', 'v3', start + 0.15, {
        duration: 0.9,
        params: { intensity: 0.5, size: 0.5, color: '#cfcfcf', x: 0.5, y: 0.62 },
      }),
      makeAudioClip('fast-whoosh', 'a2', start),
    ],
  },
  {
    id: 'short-battle',
    name: 'Batalla corta',
    icon: '🥊',
    description: 'Intercambio completo: carga, choque, golpe y explosión final.',
    tags: ['combo', '4 golpes', 'final'],
    duration: 5.4,
    build: (start) => [
      makeEffectClip('beam-charge', 'v3', start, {
        duration: 1.2,
        params: { intensity: 0.7, size: 0.4, color: '#4dd2ff', x: 0.3, y: 0.5 },
      }),
      makeEffectClip('beam-clash', 'v3', start + 1.2, {
        duration: 1.6,
        params: { intensity: 0.85, size: 0.5, color: '#4dd2ff', x: 0.5, y: 0.45, variant: 'centro' },
      }),
      makeEffectClip('comic-impact', 'v3', start + 3, {
        duration: 0.4,
        params: { intensity: 0.85, size: 0.5, color: '#ffd25a', x: 0.6, y: 0.45 },
      }),
      makeEffectClip('camera-shake', 'v3', start + 3, {
        duration: 0.7,
        params: { intensity: 0.85, size: 0.5, color: '#fff', x: 0.5, y: 0.5, variant: 'hard' },
      }),
      makeEffectClip('shockwave-ring', 'v3', start + 4.1, {
        duration: 0.8,
        params: { intensity: 0.9, size: 0.7, color: '#ffd25a', x: 0.5, y: 0.55 },
      }),
      makeEffectClip('explosion', 'v3', start + 4.2, {
        duration: 1.1,
        params: { intensity: 0.95, size: 0.6, color: '#ff8a2b', x: 0.5, y: 0.5 },
      }),
      makeAudioClip('power-up', 'a2', start),
      makeAudioClip('beam', 'a2', start + 1.25),
      makeAudioClip('punch', 'a2', start + 3.02),
      makeAudioClip('large-explosion', 'a2', start + 4.15),
    ],
  },
]

