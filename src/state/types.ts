/**
 * Core domain model for StopMotion Studio.
 *
 * Design rule: everything in this file is plain, serialisable data. Heavy runtime
 * objects (decoded images, AudioBuffers, <video> elements) never live in the store —
 * they live in `assetRegistry` and are referenced by id. That keeps undo/redo cheap,
 * keeps React re-renders light, and avoids holding big blobs in application state.
 */

export type TrackKind = 'video' | 'audio'

export interface Track {
  id: string
  /** Display label, e.g. "VIDEO 1 — Stop Motion". */
  name: string
  kind: TrackKind
  muted: boolean
  hidden: boolean
  locked: boolean
}

export type ClipKind = 'sequence' | 'video' | 'image' | 'audio' | 'effect' | 'text'

export interface Transform {
  /** Offset from centre, in project pixels. */
  x: number
  y: number
  /** 1 = fit to frame. */
  scale: number
  /** Degrees. */
  rotation: number
  /** 0..1 */
  opacity: number
}

export interface ChromaKey {
  enabled: boolean
  /** Hex key colour, e.g. "#00d13f". */
  color: string
  /** 0..1 — how far from the key colour still counts as background. */
  tolerance: number
  /** 0..1 — width of the soft alpha ramp at the edge. */
  softness: number
  /** 0..1 — how aggressively matched pixels are removed. */
  strength: number
}

export interface TextProps {
  content: string
  preset: string
  font: string
  size: number
  color: string
  strokeColor: string
  strokeWidth: number
  align: 'left' | 'center' | 'right'
  x: number
  y: number
}

/** Free-form effect parameters; each effect declares which ones it uses. */
export interface EffectParams {
  intensity: number
  size: number
  color: string
  x: number
  y: number
  /** For effects with discrete strength options (e.g. camera shake). */
  variant?: string
}

/**
 * A single clip on the timeline. Fields are optional per `kind` rather than using a
 * discriminated union, because the inspector reads and writes them generically —
 * this keeps the property panel simple and makes adding new clip kinds cheap.
 */
export interface Clip {
  id: string
  trackId: string
  kind: ClipKind
  name: string
  /** Seconds from project start. */
  start: number
  /** Seconds. */
  duration: number

  // --- visual media (sequence | video | image) ---
  assetId?: string
  /** Playback rate for stop-motion sequences, in frames per second. */
  fps?: number
  /** 1 = normal speed. */
  speed?: number
  transform?: Transform
  chroma?: ChromaKey

  // --- effect ---
  effectId?: string
  params?: EffectParams

  // --- text ---
  text?: TextProps

  // --- audio ---
  soundId?: string
  /** 0..1.5 */
  volume?: number
  /** Seconds. */
  fadeIn?: number
  fadeOut?: number
}

export interface Project {
  name: string
  width: number
  height: number
  /** Project timebase; new stop-motion clips inherit this. */
  fps: number
  tracks: Track[]
  clips: Clip[]
}

export type MediaKind = 'sequence' | 'video' | 'image' | 'audio'

/** Lightweight metadata describing something in the media bin. */
export interface MediaAsset {
  id: string
  kind: MediaKind
  name: string
  /** Frame count for sequences, 1 for stills. */
  frameCount: number
  /** Natural duration in seconds — videos and audio only. */
  duration?: number
  width?: number
  height?: number
  /** data: URL used for the bin thumbnail. Kept small (see THUMB_SIZE). */
  thumbnail: string
  /** True for assets shipped with the demo project. */
  builtIn?: boolean
}

export type SidebarSection = 'media' | 'effects' | 'sounds' | 'text' | 'ai'
