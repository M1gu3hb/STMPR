import type { EffectParams } from '../state/types.ts'

export type EffectCategory = 'anime' | 'explosions' | 'camera' | 'visual' | 'transition'

/**
 * Where an effect sits in the compositing pipeline.
 *  - `overlay`  drawn into the frame at a position (beams, explosions, auras)
 *  - `camera`   perturbs the virtual camera before the frame is drawn (shake, zoom)
 *  - `post`     a full-frame pass applied after everything else (glitch, vignette)
 */
export type EffectLayer = 'overlay' | 'camera' | 'post'

export type EffectControl = 'intensity' | 'size' | 'color' | 'position' | 'duration' | 'variant'

export interface EffectVariant {
  id: string
  label: string
}

export interface EffectDef {
  id: string
  name: string
  icon: string
  category: EffectCategory
  layer: EffectLayer
  /** Seconds — the length the clip gets when dropped on the timeline. */
  defaultDuration: number
  defaults: EffectParams
  /** Only these controls appear in the inspector. Fewer knobs, on purpose. */
  controls: EffectControl[]
  variants?: EffectVariant[]
  description: string
}

const base: EffectParams = { intensity: 0.7, size: 0.5, color: '#5b8cff', x: 0.5, y: 0.5 }

export const EFFECTS: EffectDef[] = [
  // ---------------- Anime / Acción ----------------
  {
    id: 'energy-beam',
    name: 'Energy Beam',
    icon: '⚡',
    category: 'anime',
    layer: 'overlay',
    defaultDuration: 1.2,
    defaults: { ...base, color: '#4dd2ff', x: 0.32, y: 0.46, size: 0.55 },
    controls: ['intensity', 'size', 'color', 'position', 'duration'],
    description: 'Rayo de energía con carga, disparo y destello de impacto.',
  },
  {
    id: 'impact',
    name: 'Impact',
    icon: '💥',
    category: 'anime',
    layer: 'overlay',
    defaultDuration: 0.6,
    defaults: { ...base, color: '#ffd25a', size: 0.55 },
    controls: ['intensity', 'size', 'color', 'position', 'duration'],
    description: 'Onda de choque radial con destello central.',
  },
  {
    id: 'aura',
    name: 'Aura',
    icon: '✨',
    category: 'anime',
    layer: 'overlay',
    defaultDuration: 2,
    defaults: { ...base, color: '#7c5cff', size: 0.5, intensity: 0.6 },
    controls: ['intensity', 'size', 'color', 'position', 'duration'],
    description: 'Aura pulsante con partículas ascendentes.',
  },
  {
    id: 'energy-ball',
    name: 'Energy Ball',
    icon: '🔵',
    category: 'anime',
    layer: 'overlay',
    defaultDuration: 1.4,
    defaults: { ...base, color: '#48e5ff', size: 0.35 },
    controls: ['intensity', 'size', 'color', 'position', 'duration'],
    description: 'Esfera de energía con anillos orbitando.',
  },
  {
    id: 'portal',
    name: 'Portal',
    icon: '🌀',
    category: 'anime',
    layer: 'overlay',
    defaultDuration: 2,
    defaults: { ...base, color: '#a855f7', size: 0.5 },
    controls: ['intensity', 'size', 'color', 'position', 'duration'],
    description: 'Vórtice giratorio que se abre y se cierra.',
  },
  {
    id: 'slash',
    name: 'Slash',
    icon: '🗡️',
    category: 'anime',
    layer: 'overlay',
    defaultDuration: 0.5,
    defaults: { ...base, color: '#ffffff', size: 0.6 },
    controls: ['intensity', 'size', 'color', 'position', 'duration'],
    description: 'Corte curvo con estela luminosa.',
  },
  {
    id: 'speed-lines',
    name: 'Speed Lines',
    icon: '💨',
    category: 'anime',
    layer: 'overlay',
    defaultDuration: 0.8,
    defaults: { ...base, color: '#ffffff', intensity: 0.55, size: 0.5 },
    controls: ['intensity', 'size', 'color', 'duration'],
    description: 'Líneas de velocidad radiales estilo manga.',
  },

  // ---------------- Explosiones ----------------
  {
    id: 'explosion',
    name: 'Explosion',
    icon: '🔥',
    category: 'explosions',
    layer: 'overlay',
    defaultDuration: 1.1,
    defaults: { ...base, color: '#ff8a2b', size: 0.6, intensity: 0.85 },
    controls: ['intensity', 'size', 'color', 'position', 'duration'],
    description: 'Bola de fuego con humo y escombros.',
  },
  {
    id: 'smoke',
    name: 'Smoke',
    icon: '💨',
    category: 'explosions',
    layer: 'overlay',
    defaultDuration: 2.2,
    defaults: { ...base, color: '#9aa0ad', size: 0.55, intensity: 0.5 },
    controls: ['intensity', 'size', 'color', 'position', 'duration'],
    description: 'Humo que asciende y se disipa.',
  },
  {
    id: 'sparks',
    name: 'Sparks',
    icon: '✨',
    category: 'explosions',
    layer: 'overlay',
    defaultDuration: 1,
    defaults: { ...base, color: '#ffcf5a', size: 0.5, intensity: 0.7 },
    controls: ['intensity', 'size', 'color', 'position', 'duration'],
    description: 'Chispas con estela y gravedad.',
  },
  {
    id: 'dust',
    name: 'Dust',
    icon: '🌪️',
    category: 'explosions',
    layer: 'overlay',
    defaultDuration: 1.6,
    defaults: { ...base, color: '#c8b79a', size: 0.6, intensity: 0.5, y: 0.78 },
    controls: ['intensity', 'size', 'color', 'position', 'duration'],
    description: 'Polvo a ras de suelo que se expande.',
  },

  // ---------------- Cámara ----------------
  {
    id: 'camera-shake',
    name: 'Camera Shake',
    icon: '📳',
    category: 'camera',
    layer: 'camera',
    defaultDuration: 0.8,
    defaults: { ...base, intensity: 0.5, variant: 'medium' },
    controls: ['variant', 'duration'],
    variants: [
      { id: 'soft', label: 'Suave' },
      { id: 'medium', label: 'Medio' },
      { id: 'hard', label: 'Fuerte' },
    ],
    description: 'Sacudida de cámara con caída natural.',
  },
  {
    id: 'punch-zoom',
    name: 'Punch Zoom',
    icon: '🔍',
    category: 'camera',
    layer: 'camera',
    defaultDuration: 0.45,
    defaults: { ...base, intensity: 0.6 },
    controls: ['intensity', 'duration'],
    description: 'Acercamiento brusco que vuelve a su sitio.',
  },
  {
    id: 'motion-blur',
    name: 'Motion Blur',
    icon: '💨',
    category: 'camera',
    layer: 'camera',
    defaultDuration: 0.6,
    defaults: { ...base, intensity: 0.5 },
    controls: ['intensity', 'duration'],
    description: 'Desenfoque de movimiento sobre la escena.',
  },
  {
    id: 'handheld',
    name: 'Handheld',
    icon: '🎥',
    category: 'camera',
    layer: 'camera',
    defaultDuration: 3,
    defaults: { ...base, intensity: 0.4 },
    controls: ['intensity', 'duration'],
    description: 'Movimiento sutil de cámara en mano.',
  },
  {
    id: 'flash',
    name: 'Flash',
    icon: '⚡',
    category: 'camera',
    layer: 'post',
    defaultDuration: 0.35,
    defaults: { ...base, color: '#ffffff', intensity: 0.9 },
    controls: ['intensity', 'color', 'duration'],
    description: 'Destello a pantalla completa.',
  },

  // ---------------- Visuales ----------------
  {
    id: 'glitch',
    name: 'Glitch',
    icon: '📺',
    category: 'visual',
    layer: 'post',
    defaultDuration: 0.7,
    defaults: { ...base, intensity: 0.6 },
    controls: ['intensity', 'duration'],
    description: 'Cortes digitales y desplazamiento de líneas.',
  },
  {
    id: 'rgb-split',
    name: 'RGB Split',
    icon: '🔴',
    category: 'visual',
    layer: 'post',
    defaultDuration: 0.9,
    defaults: { ...base, intensity: 0.5 },
    controls: ['intensity', 'duration'],
    description: 'Separación cromática tipo aberración.',
  },
  {
    id: 'glow',
    name: 'Glow',
    icon: '🌟',
    category: 'visual',
    layer: 'post',
    defaultDuration: 2,
    defaults: { ...base, intensity: 0.5 },
    controls: ['intensity', 'duration'],
    description: 'Brillo suave sobre las zonas claras.',
  },
  {
    id: 'bloom',
    name: 'Bloom',
    icon: '💡',
    category: 'visual',
    layer: 'post',
    defaultDuration: 2,
    defaults: { ...base, intensity: 0.6 },
    controls: ['intensity', 'duration'],
    description: 'Sangrado luminoso cinematográfico.',
  },
  {
    id: 'pixelate',
    name: 'Pixelate',
    icon: '🟦',
    category: 'visual',
    layer: 'post',
    defaultDuration: 0.8,
    defaults: { ...base, intensity: 0.5 },
    controls: ['intensity', 'duration'],
    description: 'Pixelado retro a pantalla completa.',
  },
  {
    id: 'vignette',
    name: 'Vignette',
    icon: '⭕',
    category: 'visual',
    layer: 'post',
    defaultDuration: 3,
    defaults: { ...base, intensity: 0.5 },
    controls: ['intensity', 'duration'],
    description: 'Oscurecimiento de bordes para enfocar el centro.',
  },
  {
    id: 'blur',
    name: 'Blur',
    icon: '🌫️',
    category: 'visual',
    layer: 'post',
    defaultDuration: 1,
    defaults: { ...base, intensity: 0.4 },
    controls: ['intensity', 'duration'],
    description: 'Desenfoque general de la imagen.',
  },

  // ---------------- Transiciones ----------------
  {
    id: 'trans-fade',
    name: 'Fade',
    icon: '◐',
    category: 'transition',
    layer: 'post',
    defaultDuration: 0.8,
    defaults: { ...base, color: '#000000', intensity: 1 },
    controls: ['color', 'duration'],
    description: 'Fundido a negro y de vuelta.',
  },
  {
    id: 'trans-flash',
    name: 'Flash',
    icon: '⚡',
    category: 'transition',
    layer: 'post',
    defaultDuration: 0.5,
    defaults: { ...base, color: '#ffffff', intensity: 1 },
    controls: ['color', 'duration'],
    description: 'Corte con destello blanco.',
  },
  {
    id: 'trans-zoom',
    name: 'Zoom',
    icon: '🔍',
    category: 'transition',
    layer: 'camera',
    defaultDuration: 0.6,
    defaults: { ...base, intensity: 0.8 },
    controls: ['intensity', 'duration'],
    description: 'Transición por acercamiento rápido.',
  },
  {
    id: 'trans-glitch',
    name: 'Glitch',
    icon: '📺',
    category: 'transition',
    layer: 'post',
    defaultDuration: 0.5,
    defaults: { ...base, intensity: 0.9 },
    controls: ['intensity', 'duration'],
    description: 'Transición con ruido digital.',
  },
  {
    id: 'trans-blur',
    name: 'Blur',
    icon: '🌫️',
    category: 'transition',
    layer: 'post',
    defaultDuration: 0.6,
    defaults: { ...base, intensity: 0.9 },
    controls: ['intensity', 'duration'],
    description: 'Transición por desenfoque.',
  },
  {
    id: 'trans-swipe',
    name: 'Swipe',
    icon: '➡️',
    category: 'transition',
    layer: 'post',
    defaultDuration: 0.6,
    defaults: { ...base, color: '#0a0a10', intensity: 1 },
    controls: ['color', 'duration'],
    description: 'Barrido lateral que cubre y descubre.',
  },
  {
    id: 'trans-dissolve',
    name: 'Dissolve',
    icon: '✳️',
    category: 'transition',
    layer: 'post',
    defaultDuration: 0.8,
    defaults: { ...base, color: '#000000', intensity: 0.9 },
    controls: ['color', 'duration'],
    description: 'Disolución granulada entre escenas.',
  },
]

export const EFFECTS_BY_ID: Record<string, EffectDef> = Object.fromEntries(
  EFFECTS.map((e) => [e.id, e]),
)

export function getEffect(id: string | undefined): EffectDef | undefined {
  return id ? EFFECTS_BY_ID[id] : undefined
}

export const EFFECT_CATEGORIES: { id: EffectCategory; label: string }[] = [
  { id: 'anime', label: 'Anime / Acción' },
  { id: 'explosions', label: 'Explosiones' },
  { id: 'camera', label: 'Cámara' },
  { id: 'visual', label: 'Visuales' },
]
