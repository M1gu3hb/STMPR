/**
 * Regression tests for the chroma-on-video P0.
 *
 * The bug was `'width' in frame ? frame.width : 0`. An HTMLVideoElement *does* have
 * a `width` property — the HTML attribute — and it is 0 unless somebody sets it, so
 * keying a video silently produced a 0x0 canvas and bailed out. These tests pin the
 * property each source type must be read from.
 */

import test from 'node:test'
import assert from 'node:assert/strict'

// The DOM constructors must exist before the module under test is imported, because
// `drawableSize` looks them up on globalThis to do instanceof checks.
class FakeHTMLVideoElement {
  width = 0
  height = 0
  videoWidth = 0
  videoHeight = 0
  readyState = 0
}
class FakeHTMLImageElement {
  width = 0
  height = 0
  naturalWidth = 0
  naturalHeight = 0
}
class FakeVideoFrame {
  codedWidth = 0
  codedHeight = 0
  displayWidth = 0
  displayHeight = 0
}

const g = globalThis as Record<string, unknown>
g.HTMLVideoElement = FakeHTMLVideoElement
g.HTMLImageElement = FakeHTMLImageElement
g.VideoFrame = FakeVideoFrame

const { drawableReady, drawableSize, proxySize } = await import('../src/media/drawable.ts')
type AnyDrawable = Parameters<typeof drawableSize>[0]

test('un <video> se mide por videoWidth, nunca por el atributo width', () => {
  const video = new FakeHTMLVideoElement()
  // Exactly the shape that broke production: the attribute is 0, the media is 1080p.
  video.width = 0
  video.height = 0
  video.videoWidth = 1920
  video.videoHeight = 1080

  assert.deepEqual(drawableSize(video as unknown as AnyDrawable), { w: 1920, h: 1080 })
})

test('un <video> con atributo width distinto sigue midiéndose por el medio', () => {
  const video = new FakeHTMLVideoElement()
  video.width = 320 // CSS/layout size, no la resolución real
  video.height = 180
  video.videoWidth = 1280
  video.videoHeight = 720

  assert.deepEqual(drawableSize(video as unknown as AnyDrawable), { w: 1280, h: 720 })
})

test('una <img> se mide por naturalWidth y cae a width si aún no hay natural', () => {
  const img = new FakeHTMLImageElement()
  img.naturalWidth = 800
  img.naturalHeight = 600
  img.width = 100
  assert.deepEqual(drawableSize(img as unknown as AnyDrawable), { w: 800, h: 600 })

  const undecoded = new FakeHTMLImageElement()
  undecoded.width = 100
  undecoded.height = 50
  assert.deepEqual(drawableSize(undecoded as unknown as AnyDrawable), { w: 100, h: 50 })
})

test('un VideoFrame usa displayWidth (aspecto/rotación aplicados), no codedWidth', () => {
  const frame = new FakeVideoFrame()
  frame.codedWidth = 1920
  frame.codedHeight = 1088 // altura codificada con padding
  frame.displayWidth = 1920
  frame.displayHeight = 1080
  assert.deepEqual(drawableSize(frame as unknown as AnyDrawable), { w: 1920, h: 1080 })
})

test('ImageBitmap y canvas se miden por width/height', () => {
  assert.deepEqual(drawableSize({ width: 640, height: 360 } as unknown as AnyDrawable), {
    w: 640,
    h: 360,
  })
})

test('un <video> sin datos todavía no está listo para dibujar', () => {
  const video = new FakeHTMLVideoElement()
  video.videoWidth = 1920
  video.videoHeight = 1080
  video.readyState = 1
  assert.equal(drawableReady(video as unknown as AnyDrawable), false)

  video.readyState = 2
  assert.equal(drawableReady(video as unknown as AnyDrawable), true)
})

test('drawableSize devuelve cero (no lanza) cuando el medio no tiene dimensiones', () => {
  const video = new FakeHTMLVideoElement()
  assert.deepEqual(drawableSize(video as unknown as AnyDrawable), { w: 0, h: 0 })
  assert.equal(drawableReady(video as unknown as AnyDrawable), false)
})

test('proxySize limita el lado largo conservando la relación de aspecto', () => {
  assert.deepEqual(proxySize({ w: 3840, h: 2160 }, 960), { w: 960, h: 540 })
  assert.deepEqual(proxySize({ w: 1080, h: 1920 }, 960), { w: 540, h: 960 })
})

test('proxySize no amplía imágenes pequeñas ni recorta con presupuesto infinito', () => {
  assert.deepEqual(proxySize({ w: 320, h: 180 }, 960), { w: 320, h: 180 })
  assert.deepEqual(proxySize({ w: 3840, h: 2160 }, Infinity), { w: 3840, h: 2160 })
})
