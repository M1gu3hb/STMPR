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

  // --- matte shaping (optional so v2 projects load unchanged) ---
  /** 0..1 — how much key-colour spill is pulled out of surviving pixels. */
  despill?: number
  /** -1..1 — negative erodes the matte (eats the edge), positive dilates it. */
  shrink?: number
  /** 0..1 — blur applied to the alpha matte only, softening the cut edge. */
  edgeBlur?: number
  /** Swaps foreground and background — keeps the key colour, drops the rest. */
  invert?: boolean
  /** Renders the alpha matte as greyscale instead of the keyed image. */
  viewMatte?: boolean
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

  // --- source mapping (what makes split/trim real instead of a restart) ---
  /** Sequences: first source tick this clip shows (ticks = hold-expanded frames). */
  sourceTickOffset?: number
  /**
   * Sequences: how many source ticks this clip shows.
   *
   * This is the field whose absence caused clips to swallow the whole asset: any
   * frame edit re-timed *every* clip to "offset → end of asset", so the right half
   * of a split grew over its neighbour. A clip with an explicit span keeps it.
   * Undefined means "follow the asset" — see {@link Clip.followAsset}.
   */
  sourceTickDuration?: number
  /** Video & audio: seconds into the source where this clip begins. */
  sourceStartSec?: number
  /** Video & audio: how many seconds of source this clip consumes. */
  sourceSpanSec?: number
  /**
   * True while the clip mirrors the whole remaining asset: adding photos or
   * changing holds extends it. Split and trim clear it, pinning the range.
   */
  followAsset?: boolean
  /**
   * Explicit repeat. A slot longer than the available source shows the missing
   * range as empty unless this is set — duration is never silently invented.
   */
  loop?: boolean
  /** Effects: seconds of the effect's life already elapsed when this clip starts. */
  phaseOffsetSec?: number
  /** Effects: the full conceptual length; progress = (local+phase)/sourceDurationSec. */
  sourceDurationSec?: number
  /** Stable per-clip randomness for effects; split keeps it, a new effect gets its own. */
  effectSeed?: number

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
  /**
   * Video clips only: mix the container's own audio track. Undefined behaves as
   * enabled when the asset reports `hasEmbeddedAudio`, so importing a clip with
   * sound does not silently drop it.
   */
  videoAudioEnabled?: boolean
  /** 0..1.5 */
  volume?: number
  /** Seconds. */
  fadeIn?: number
  fadeOut?: number
}

/** Bumped on breaking model changes; persistence migrates older versions forward. */
export const PROJECT_SCHEMA_VERSION = 2

export interface Project {
  /** Stable identity used by persistence; assigned on creation. */
  id: string
  schemaVersion: number
  name: string
  width: number
  height: number
  /** Project timebase; new stop-motion clips inherit this. */
  fps: number
  tracks: Track[]
  clips: Clip[]
  /** Media bin — assets belong to the project so save/load/export travel together. */
  assets: MediaAsset[]
  createdAt: number
  modifiedAt: number
}

export type MediaKind = 'sequence' | 'video' | 'image' | 'audio'

/**
 * One photograph of a stop-motion sequence. Frames reference blobs by id — the
 * pixels live in the asset registry / IndexedDB, never in application state.
 */
export interface FrameItem {
  id: string
  /** Key into the blob store; duplicated frames share the same blobId. */
  blobId: string
  /** Timeline ticks this frame occupies (exposure/hold). Minimum 1. */
  hold: number
  enabled: boolean
  note?: string
}

/** Lightweight metadata describing something in the media bin. All serialisable. */
export interface MediaAsset {
  id: string
  kind: MediaKind
  name: string
  /**
   * Editable frames for imported/captured sequences. Built-in demo sequences render
   * procedurally instead (no frames[]) and can be materialised on demand.
   */
  frames?: FrameItem[]
  /** Frame count for provider-based sequences; for frames[] assets it is derived. */
  frameCount: number
  /** Natural duration in seconds — videos and audio only. */
  duration?: number
  width?: number
  height?: number
  /** Blob key for video/audio originals (sequences reference blobs per frame). */
  blobId?: string
  /** Videos only: the container carries an audio track we can decode and mix. */
  hasEmbeddedAudio?: boolean
  /** True for assets shipped with the demo project. */
  builtIn?: boolean
}

export type SidebarSection = 'media' | 'capture' | 'effects' | 'sounds' | 'text' | 'ai'

/** A blob a project references that is not present in storage. */
export interface MissingMedia {
  blobId: string
  assetId: string
  assetName: string
  /** Index into `asset.frames`, or -1 for a whole-asset blob (video/audio). */
  frameIndex: number
}
