/**
 * One place that knows how big a drawable really is.
 *
 * This exists because every drawable type reports its pixel size through a
 * different property, and getting it wrong fails *silently*:
 *
 *   - `ImageBitmap`        → width / height           (correct)
 *   - `HTMLCanvasElement`  → width / height           (correct)
 *   - `OffscreenCanvas`    → width / height           (correct)
 *   - `HTMLImageElement`   → naturalWidth / naturalHeight; `width` is the *layout*
 *                            size and is 0 for an image that was never in the DOM
 *   - `HTMLVideoElement`   → videoWidth / videoHeight; `width` is the HTML
 *                            *attribute* and is 0 unless somebody set it
 *   - `VideoFrame`         → displayWidth / displayHeight (codedWidth ignores the
 *                            sample aspect ratio and rotation)
 *
 * The chroma keyer used `'width' in frame ? frame.width : 0`, which is `0` for a
 * plain `<video>` — so keying a video returned null and the green stayed. Any code
 * that needs pixel dimensions must call `drawableSize` instead of reading `.width`.
 */

/** Anything the compositor can pass to `ctx.drawImage`. */
export type DrawableSource =
  | ImageBitmap
  | HTMLCanvasElement
  | OffscreenCanvas
  | HTMLImageElement
  | HTMLVideoElement
  | VideoFrame

export interface DrawableSize {
  w: number
  h: number
}

/** `true` when the constructor exists in this realm (Node tests have no DOM). */
function isInstance(value: unknown, ctor: string): boolean {
  const global = globalThis as Record<string, unknown>
  const Ctor = global[ctor] as (new (...args: never[]) => unknown) | undefined
  return typeof Ctor === 'function' && value instanceof Ctor
}

/**
 * Real pixel dimensions of any drawable. Returns `{ w: 0, h: 0 }` when the source
 * is not ready yet (a video before `loadedmetadata`, an image before `decode`),
 * which callers must treat as "skip this frame", never as "size zero".
 */
export function drawableSize(source: DrawableSource): DrawableSize {
  if (isInstance(source, 'HTMLVideoElement')) {
    const v = source as HTMLVideoElement
    return { w: v.videoWidth, h: v.videoHeight }
  }
  if (isInstance(source, 'HTMLImageElement')) {
    const i = source as HTMLImageElement
    return { w: i.naturalWidth || i.width, h: i.naturalHeight || i.height }
  }
  if (isInstance(source, 'VideoFrame')) {
    const f = source as VideoFrame
    return { w: f.displayWidth || f.codedWidth, h: f.displayHeight || f.codedHeight }
  }
  const sized = source as { width?: number; height?: number }
  return { w: sized.width ?? 0, h: sized.height ?? 0 }
}

/** True when the source has usable pixels right now. */
export function drawableReady(source: DrawableSource): boolean {
  if (isInstance(source, 'HTMLVideoElement')) {
    const v = source as HTMLVideoElement
    return v.readyState >= 2 && v.videoWidth > 0
  }
  const { w, h } = drawableSize(source)
  return w > 0 && h > 0
}

/**
 * Size to process a frame at, capped to `maxDimension` while preserving aspect.
 * Preview keying runs on a proxy (reading 4K pixels per frame stalls playback);
 * export passes `Infinity` to work at full resolution.
 */
export function proxySize(size: DrawableSize, maxDimension: number): DrawableSize {
  const largest = Math.max(size.w, size.h)
  if (!Number.isFinite(maxDimension) || largest <= maxDimension || largest === 0) {
    return { w: size.w, h: size.h }
  }
  const scale = maxDimension / largest
  return {
    w: Math.max(1, Math.round(size.w * scale)),
    h: Math.max(1, Math.round(size.h * scale)),
  }
}
