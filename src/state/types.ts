/**
 * Core domain model for StopMotion Studio.
 *
 * Design rule: everything in this file is plain, serialisable data. Heavy runtime
 * objects (decoded images, AudioBuffers, <video> elements) never live in the store —
 * they live in `assetRegistry` and are referenced by id. That keeps undo/redo cheap,
 * keeps React re-renders light, and avoids holding big blobs in application state.
 */

export type TrackKind = 'video' | 'audio'

/** What an audio track is *for* — drives ducking and the voice recorder target. */
export type AudioRole = 'music' | 'sfx' | 'voice'

export interface Track {
  id: string
  /** Display label, e.g. "VIDEO 1 — Stop Motion". */
  name: string
  kind: TrackKind
  muted: boolean
  hidden: boolean
  locked: boolean
  /** When any track of a kind is solo, only solo tracks of that kind play/show. */
  solo?: boolean
  /** Row height in px; undefined = default per kind. */
  height?: number
  /** Track-level gain multiplier, 0..1.5 (audio tracks). */
  gain?: number
  /** Track-level stereo pan, -1..1 (audio tracks). */
  pan?: number
  /** Audio tracks: role for mixing behaviour (ducking targets 'music'). */
  audioRole?: AudioRole
  /** Music tracks with this on dip automatically while voice clips play. */
  duckUnderVoice?: boolean
}

/** A named point on the ruler. Serialised with the project. */
export interface Marker {
  id: string
  /** Seconds from project start. */
  time: number
  name?: string
  color?: string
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
  /** Non-uniform scale multipliers on top of `scale`. Default 1. */
  scaleX?: number
  scaleY?: number
  /** Mirror the media. Capture stays unmirrored; this is a compositional choice. */
  flipH?: boolean
  flipV?: boolean
}

/** How a media clip maps its pixels into the project frame. */
export type FitMode = 'cover' | 'contain' | 'stretch'

/** Normalised source crop rectangle (0..1 of the medium). */
export interface CropRect {
  x: number
  y: number
  w: number
  h: number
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
  /** Compositing mode for overlay effects. Default 'lighter' (additive). */
  blend?: 'lighter' | 'screen' | 'source-over'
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
  /** How the media fills the frame. Default 'cover' (historical behaviour). */
  fitMode?: FitMode
  /** Optional source crop, applied before fitting. */
  crop?: CropRect
  chroma?: ChromaKey
  /** Non-destructive per-clip mask (shapes and/or a rasterised matte). */
  mask?: ClipMask
  /** Motion-tracking trajectory, applied per `track.applyTo`. */
  motionTrack?: MotionTrack
  /** Animated properties; times are seconds local to the clip. */
  keyframes?: import('./keyframes.ts').KeyframeMap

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
  /** Stereo position, -1 (left) .. 1 (right). */
  pan?: number
  /** Seconds. */
  fadeIn?: number
  fadeOut?: number
  /** Voice processing chain for recorded audio. */
  voiceFx?: VoiceFx
}

// ---------------------------------------------------------------- masks

export type MaskShapeKind = 'rect' | 'ellipse' | 'polygon' | 'brush'

/**
 * One mask shape in normalised media coordinates (0..1 of the source frame).
 * Brush strokes are polylines with a radius; `erase` subtracts from the matte.
 */
export interface MaskShape {
  id: string
  kind: MaskShapeKind
  /** rect/ellipse: bounding box. */
  x?: number
  y?: number
  w?: number
  h?: number
  /** polygon/brush: vertex list, pairs of normalised coordinates. */
  points?: number[]
  /** brush: stroke radius as a fraction of the media's largest side. */
  radius?: number
  erase?: boolean
}

export interface ClipMask {
  enabled: boolean
  shapes: MaskShape[]
  /** Optional rasterised matte (e.g. from GrabCut), stored as a blob (PNG alpha). */
  bitmapBlobId?: string
  /** 0..1 — blur applied to the matte edge. */
  feather: number
  /** -1..1 — negative contracts the matte, positive expands it. */
  expand: number
  invert: boolean
  /** Render the matte itself instead of the masked media. */
  viewMatte?: boolean
}

// ---------------------------------------------------------------- tracking

export interface MotionTrackPoint {
  /** Source tick (sequences) or source frame index at the tracked fps (video). */
  tick: number
  /** Offset from the first tracked frame, in normalised media coordinates. */
  dx: number
  dy: number
  /** 0..1 — fraction of feature points that survived into this frame. */
  confidence: number
}

export interface MotionTrack {
  enabled: boolean
  /** The region the features were detected in (normalised media coords). */
  region: { x: number; y: number; w: number; h: number }
  points: MotionTrackPoint[]
  /** What the trajectory drives. */
  applyTo: 'transform' | 'mask'
}

// ---------------------------------------------------------------- voice FX

export interface VoiceFx {
  enabled: boolean
  preset: string
  /** dB below which the gate mutes; 0 disables. */
  gateThresholdDb: number
  /** EQ gains in dB. */
  eqLowDb: number
  eqMidDb: number
  eqHighDb: number
  compressor: boolean
  /** Semitones, -12..12; 0 disables. */
  pitchSemitones: number
  /** 0..1 waveshaper drive; 0 disables. */
  distortion: number
  /** 0..1 mix; 0 disables. */
  delayMix: number
  delayTimeSec: number
  delayFeedback: number
  /** 0..1 mix; 0 disables. */
  reverbMix: number
  /** Seconds of procedural impulse response. */
  reverbSize: number
}

/** Bumped on breaking model changes; persistence migrates older versions forward. */
export const PROJECT_SCHEMA_VERSION = 3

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
  /** Named ruler positions. */
  markers?: Marker[]
  /** Work-area range for looped playback and ranged export, in seconds. */
  inPoint?: number
  outPoint?: number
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
  /** Generated music: the parameters that produced it, for later re-editing. */
  musicParams?: import('../audio/musicGenerator.ts').MusicParams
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
