/**
 * OpenCV.js loader.
 *
 * The official Apache-2.0 build (docs.opencv.org 4.x → 4.13.0) is vendored into
 * `public/vendor/opencv/` and served from our own origin — no CDN at runtime, per
 * the project's dependency rules. It is ~10.5 MB of WASM, so it loads lazily the
 * first time a mask/tracking feature actually needs it, never at startup.
 */

// OpenCV.js has no official TS types; we declare the handful of APIs we call.
export interface CvMat {
  delete(): void
  rows: number
  cols: number
  data: Uint8Array
  data32F: Float32Array
  ucharPtr(row: number, col: number): Uint8Array
  setTo(value: unknown): void
}

export interface CvSize {
  width: number
  height: number
}

export interface Cv {
  Mat: {
    new (): CvMat
    new (rows: number, cols: number, type: number): CvMat
    zeros(rows: number, cols: number, type: number): CvMat
  }
  Size: new (width: number, height: number) => CvSize
  Rect: new (x: number, y: number, w: number, h: number) => unknown
  Scalar: new (...values: number[]) => unknown
  TermCriteria: new (type: number, maxCount: number, epsilon: number) => unknown
  matFromImageData(imageData: ImageData): CvMat
  cvtColor(src: CvMat, dst: CvMat, code: number): void
  grabCut(
    img: CvMat,
    mask: CvMat,
    rect: unknown,
    bgdModel: CvMat,
    fgdModel: CvMat,
    iterCount: number,
    mode: number,
  ): void
  goodFeaturesToTrack(
    image: CvMat,
    corners: CvMat,
    maxCorners: number,
    qualityLevel: number,
    minDistance: number,
  ): void
  calcOpticalFlowPyrLK(
    prevImg: CvMat,
    nextImg: CvMat,
    prevPts: CvMat,
    nextPts: CvMat,
    status: CvMat,
    err: CvMat,
    winSize?: CvSize,
    maxLevel?: number,
    criteria?: unknown,
  ): void
  morphologyEx(src: CvMat, dst: CvMat, op: number, kernel: CvMat): void
  getStructuringElement(shape: number, size: CvSize): CvMat
  COLOR_RGBA2RGB: number
  COLOR_RGBA2GRAY: number
  GC_INIT_WITH_RECT: number
  GC_INIT_WITH_MASK: number
  GC_BGD: number
  GC_FGD: number
  GC_PR_BGD: number
  GC_PR_FGD: number
  MORPH_OPEN: number
  MORPH_CLOSE: number
  MORPH_ELLIPSE: number
  CV_8UC1: number
  CV_8UC3: number
  CV_32FC2: number
  TermCriteria_EPS: number
  TermCriteria_COUNT: number
}

const OPENCV_URL = '/vendor/opencv/opencv-4.13.0.js'

let cvPromise: Promise<Cv> | null = null

/**
 * Emscripten attaches a `then` method to the Module object that yields the
 * module itself. Resolving a Promise with such a thenable makes promise
 * adoption recurse forever (the module "resolves to" itself in an endless
 * microtask loop) — the main thread locks up with no error. Deleting `then`
 * before resolving is the standard, documented workaround.
 */
function stripThenable(module: Cv): Cv {
  delete (module as { then?: unknown }).then
  return module
}

/** Loads OpenCV.js once, same-origin, resolving when the runtime is ready. */
export function loadOpenCV(): Promise<Cv> {
  cvPromise ??= new Promise<Cv>((resolve, reject) => {
    const existing = (globalThis as { cv?: unknown }).cv
    if (existing && typeof existing === 'object' && (existing as { Mat?: unknown }).Mat) {
      resolve(stripThenable(existing as Cv))
      return
    }

    const script = document.createElement('script')
    script.src = OPENCV_URL
    script.async = true
    script.onload = () => {
      const raw = (globalThis as { cv?: unknown }).cv
      // The 4.x builds ship either a ready object, an emscripten Module with
      // onRuntimeInitialized, or a factory function returning a promise.
      if (typeof raw === 'function') {
        void (raw as () => Promise<Cv>)().then((instance) => {
          ;(globalThis as { cv?: unknown }).cv = instance
          resolve(stripThenable(instance))
        }, reject)
        return
      }
      const module = raw as (Cv & { onRuntimeInitialized?: () => void }) | undefined
      if (!module) {
        reject(new Error('OpenCV no se cargó.'))
        return
      }
      // Poll instead of relying on onRuntimeInitialized: if the runtime finished
      // before we could attach the callback, that callback never fires (a classic
      // race with emscripten builds) — `Mat` appearing is the ground truth.
      const startedAt = performance.now()
      const check = () => {
        if (module.Mat) {
          resolve(stripThenable(module))
          return
        }
        if (performance.now() - startedAt > 45000) {
          reject(new Error('OpenCV tardó demasiado en iniciar.'))
          return
        }
        setTimeout(check, 100)
      }
      check()
    }
    script.onerror = () => reject(new Error('No se pudo descargar OpenCV desde el propio origen.'))
    document.head.appendChild(script)
  })
  return cvPromise
}

export function opencvLoaded(): boolean {
  const raw = (globalThis as { cv?: unknown }).cv
  return Boolean(raw && typeof raw === 'object' && (raw as { Mat?: unknown }).Mat)
}

/** Approximate download size shown before the first lazy load. */
export const OPENCV_DOWNLOAD_MB = 10.5
