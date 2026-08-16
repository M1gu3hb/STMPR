/**
 * Source-range properties.
 *
 * The P0 these pin down: `updateFrames()` re-timed every clip of an asset to
 * "my offset → end of asset". After a split that made both halves grow, so editing
 * a hold silently produced overlapping scenes with invented duration. Trim had the
 * mirror problem: nothing stopped an edge from reserving time with no footage
 * behind it.
 *
 * The rules under test:
 *   - a clip that follows its asset re-times with it
 *   - a pinned clip keeps its window and is only clamped into what still exists
 *   - split spans add up to the original exactly
 *   - trims never leave the source
 *   - fps and speed changes are reversible within tick quantisation
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  MIN_SEQUENCE_TICKS,
  avRange,
  followsAsset,
  retimeAvClip,
  retimeSequenceClip,
  sequenceRange,
  sequenceTickAt,
  splitAvRange,
  splitSequenceRange,
} from '../src/state/sourceRange.ts'
import { resizeClipRight, trimClipLeft } from '../src/state/clipOps.ts'
import { emptyProject, projectDuration, useStore } from '../src/state/store.ts'
import type { Clip, FrameItem, MediaAsset } from '../src/state/types.ts'

const SPEEDS = [0.25, 0.5, 1, 2, 4]

function seqClip(partial: Partial<Clip> = {}): Clip {
  return {
    id: 'c1',
    trackId: 'v1',
    kind: 'sequence',
    name: 'seq',
    start: 0,
    duration: 4,
    fps: 12,
    speed: 1,
    sourceTickOffset: 0,
    followAsset: true,
    ...partial,
  }
}

function frames(count: number, hold = 1, disabledEvery = 0): FrameItem[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `f${i}`,
    blobId: `b${i}`,
    hold,
    enabled: disabledEvery > 0 ? (i + 1) % disabledEvery !== 0 : true,
  }))
}

// --------------------------------------------------------------- follow vs pinned

test('un clip nuevo sigue al asset; split y trim lo fijan', () => {
  assert.equal(followsAsset(seqClip()), true)
  assert.equal(followsAsset(seqClip({ followAsset: false, sourceTickDuration: 10 })), false)
})

test('proyectos antiguos sin los campos nuevos migran a "sigue al asset"', () => {
  const legacy = seqClip({ followAsset: undefined })
  assert.equal(followsAsset(legacy), true)
  // Y por tanto su duración se deriva del asset completo.
  assert.equal(retimeSequenceClip(legacy, 12, 48).duration, 4)
})

test('un clip que sigue al asset crece al añadir fotos', () => {
  const clip = seqClip()
  assert.equal(retimeSequenceClip(clip, 12, 24).duration, 2)
  assert.equal(retimeSequenceClip(clip, 12, 48).duration, 4)
})

test('un clip fijado NO crece al añadir fotos (la regresión del solapamiento)', () => {
  const pinned = seqClip({ followAsset: false, sourceTickOffset: 24, sourceTickDuration: 24 })
  const before = retimeSequenceClip(pinned, 12, 48)
  const after = retimeSequenceClip(pinned, 12, 96) // se importan 48 fotos más
  assert.equal(before.duration, 2)
  assert.equal(after.duration, 2)
  assert.equal(after.sourceTickDuration, 24)
})

test('un clip fijado se recorta (no se rompe) si desaparece parte de su fuente', () => {
  const pinned = seqClip({ followAsset: false, sourceTickOffset: 24, sourceTickDuration: 24 })
  const shrunk = retimeSequenceClip(pinned, 12, 30) // el asset baja a 30 ticks
  assert.equal(shrunk.sourceTickOffset, 24)
  assert.equal(shrunk.sourceTickDuration, 6)
  assert.equal(shrunk.duration, 0.5)
})

test('si la fuente de un rango desaparece por completo, la duración es cero (no inventada)', () => {
  const pinned = seqClip({ followAsset: false, sourceTickOffset: 40, sourceTickDuration: 8 })
  const gone = retimeSequenceClip(pinned, 12, 12)
  assert.equal(gone.duration, 0)
})

// --------------------------------------------------------------- split

test('split reparte el rango exactamente: las dos mitades suman el original', () => {
  for (const speed of SPEEDS) {
    const clip = seqClip({ speed })
    const total = 48
    const original = sequenceRange(clip, total)
    const { left, right } = splitSequenceRange(clip, 1, total)
    assert.equal(
      (left.sourceTickDuration ?? 0) + (right.sourceTickDuration ?? 0),
      original.span,
      `velocidad ${speed}`,
    )
    assert.equal(right.sourceTickOffset, (left.sourceTickOffset ?? 0) + (left.sourceTickDuration ?? 0))
  }
})

test('split de un clip ya dividido acumula offsets y sigue sumando el rango', () => {
  const clip = seqClip({ followAsset: false, sourceTickOffset: 12, sourceTickDuration: 24 })
  const { left, right } = splitSequenceRange(clip, 1, 48)
  assert.equal(left.sourceTickOffset, 12)
  assert.equal(left.sourceTickDuration, 12)
  assert.equal(right.sourceTickOffset, 24)
  assert.equal(right.sourceTickDuration, 12)
})

test('split nunca deja una mitad vacía', () => {
  const clip = seqClip({ followAsset: false, sourceTickOffset: 0, sourceTickDuration: 2 })
  const { left, right } = splitSequenceRange(clip, 0.0001, 48)
  assert.ok((left.sourceTickDuration ?? 0) >= MIN_SEQUENCE_TICKS)
  assert.ok((right.sourceTickDuration ?? 0) >= MIN_SEQUENCE_TICKS)
})

test('split de vídeo/audio reparte el span en segundos con precisión', () => {
  const video: Clip = {
    id: 'v',
    trackId: 'v1',
    kind: 'video',
    name: 'v',
    start: 0,
    duration: 4,
    speed: 1,
    sourceStartSec: 0,
    followAsset: true,
  }
  const original = avRange(video, 4)
  const { left, right } = splitAvRange(video, 1.5, 4)
  assert.ok(Math.abs((left.sourceSpanSec ?? 0) + (right.sourceSpanSec ?? 0) - original.span) < 1e-9)
  assert.ok(Math.abs((right.sourceStartSec ?? 0) - 1.5) < 1e-9)
})

// --------------------------------------------------------------- trim clamping

test('el trim derecho nunca sobrepasa la fuente disponible (sin loop)', () => {
  const clip = seqClip({ followAsset: false, sourceTickOffset: 36, sourceTickDuration: 12 })
  // Se pide un clip de 10 s cuando sólo quedan 12 ticks (1 s a 12 fps).
  const patch = resizeClipRight(clip, 10, { ticks: 48 })
  assert.equal(patch.sourceTickDuration, 12)
  assert.equal(patch.duration, 1)
})

test('el trim derecho sí puede pasarse cuando loop es explícito', () => {
  const clip = seqClip({ followAsset: false, sourceTickOffset: 36, sourceTickDuration: 12, loop: true })
  const patch = resizeClipRight(clip, 10, { ticks: 48 })
  assert.equal(patch.sourceTickDuration, 120)
  assert.equal(patch.duration, 10)
})

test('el trim derecho de vídeo se detiene al final del metraje', () => {
  const video: Clip = {
    id: 'v',
    trackId: 'v1',
    kind: 'video',
    name: 'v',
    start: 0,
    duration: 2,
    speed: 1,
    sourceStartSec: 3,
    followAsset: false,
    sourceSpanSec: 2,
  }
  const patch = resizeClipRight(video, 10, { seconds: 5 })
  assert.ok(Math.abs((patch.sourceSpanSec ?? 0) - 2) < 1e-9) // 5 - 3 = 2 s reales
  assert.ok(Math.abs((patch.duration ?? 0) - 2) < 1e-9)
})

test('el trim izquierdo nunca produce offset negativo, a ninguna velocidad', () => {
  for (const speed of SPEEDS) {
    const clip = seqClip({ start: 5, duration: 4, speed, sourceTickOffset: 3 })
    const patch = trimClipLeft(clip, -100, { ticks: 48 })
    assert.ok((patch.sourceTickOffset ?? -1) >= 0, `velocidad ${speed}`)
    assert.ok((patch.start ?? -1) >= 0, `velocidad ${speed}`)
  }
})

test('el trim izquierdo de audio no retrocede antes del inicio del medio', () => {
  const audio: Clip = {
    id: 'a',
    trackId: 'a1',
    kind: 'audio',
    name: 'a',
    start: 5,
    duration: 2,
    speed: 1,
    sourceStartSec: 0.5,
    followAsset: false,
    sourceSpanSec: 2,
  }
  const patch = trimClipLeft(audio, -3, { seconds: 6 })
  assert.ok((patch.sourceStartSec ?? -1) >= 0)
  assert.ok(Math.abs((patch.sourceStartSec ?? -1) - 0) < 1e-9)
})

// --------------------------------------------------------------- lookup

test('un clip fijado se congela en su último tick, no invade la escena siguiente', () => {
  const clip = seqClip({ followAsset: false, sourceTickOffset: 10, sourceTickDuration: 5 })
  // Muy pasado el final del rango.
  assert.equal(sequenceTickAt(clip, 100, 48), 14)
})

test('con loop explícito, el rango se repite en vez de congelarse', () => {
  const clip = seqClip({ followAsset: false, sourceTickOffset: 10, sourceTickDuration: 5, loop: true })
  // 12 ticks transcurridos → 12 % 5 = 2 → offset + 2.
  assert.equal(sequenceTickAt(clip, 1, 48), 12)
})

// --------------------------------------------------------------- through the store

function seedSplitProject(options: { hold?: number; disabledEvery?: number } = {}) {
  const project = emptyProject('rangos')
  project.fps = 12
  const asset: MediaAsset = {
    id: 'a1',
    kind: 'sequence',
    name: 'seq',
    frames: frames(48, options.hold ?? 1, options.disabledEvery ?? 0),
    frameCount: 48,
  }
  project.assets = [asset]
  project.clips = [
    seqClip({ id: 'c1', start: 0, duration: 4, followAsset: true }),
  ].map((c) => ({ ...c, assetId: 'a1' }))
  useStore.getState().loadProject(project)
}

test('editar holds DESPUÉS de un split no solapa los clips (la regresión principal)', () => {
  seedSplitProject()
  useStore.getState().selectClip('c1')
  useStore.getState().splitClipAt(2)

  const afterSplit = useStore.getState().project.clips.filter((c) => c.kind === 'sequence')
  assert.equal(afterSplit.length, 2)

  // Subir el hold del primer frame a 4 ticks: el asset pasa de 48 a 51 ticks.
  useStore
    .getState()
    .updateFrames('a1', (fs) => fs.map((f, i) => (i === 0 ? { ...f, hold: 4 } : f)))

  const clips = useStore
    .getState()
    .project.clips.filter((c) => c.kind === 'sequence')
    .sort((a, b) => a.start - b.start)

  // Ninguna pareja se solapa.
  for (let i = 1; i < clips.length; i++) {
    const previousEnd = clips[i - 1].start + clips[i - 1].duration
    assert.ok(
      clips[i].start >= previousEnd - 1e-9,
      `el clip ${i} empieza en ${clips[i].start} pero el anterior acaba en ${previousEnd}`,
    )
  }
  // Y las mitades siguen sumando el rango original de 48 ticks.
  const spans = clips.map((c) => c.sourceTickDuration ?? 0)
  assert.equal(
    spans.reduce((a, b) => a + b, 0),
    48,
  )
})

test('borrar frames tras un split recorta el rango, nunca lo expande', () => {
  seedSplitProject()
  useStore.getState().selectClip('c1')
  useStore.getState().splitClipAt(2)

  // Se eliminan las últimas 24 fotos: la mitad derecha se queda sin fuente.
  useStore.getState().updateFrames('a1', (fs) => fs.slice(0, 24))

  const clips = useStore
    .getState()
    .project.clips.filter((c) => c.kind === 'sequence')
    .sort((a, b) => a.start - b.start)

  assert.equal(clips[0].sourceTickDuration, 24)
  assert.equal(clips[0].duration, 2)
  // La derecha pierde su fuente entera y lo dice con duración cero.
  assert.equal(clips[1].duration, 0)
})

test('FPS 12 → 6 → 12 devuelve los rangos y las duraciones al valor inicial', () => {
  seedSplitProject()
  useStore.getState().selectClip('c1')
  useStore.getState().splitClipAt(2)

  const before = useStore
    .getState()
    .project.clips.map((c) => ({ id: c.id, start: c.start, duration: c.duration, span: c.sourceTickDuration }))

  useStore.getState().setProjectFps(6)
  useStore.getState().setProjectFps(12)

  const after = useStore
    .getState()
    .project.clips.map((c) => ({ id: c.id, start: c.start, duration: c.duration, span: c.sourceTickDuration }))

  assert.equal(after.length, before.length)
  for (let i = 0; i < before.length; i++) {
    assert.equal(after[i].id, before[i].id)
    assert.ok(Math.abs(after[i].start - before[i].start) < 1e-9, `start de ${before[i].id}`)
    assert.ok(Math.abs(after[i].duration - before[i].duration) < 1e-9, `duración de ${before[i].id}`)
    assert.equal(after[i].span, before[i].span, `rango de ${before[i].id}`)
  }
})

test('las secuencias con frames desactivados cuentan sólo los ticks activos', () => {
  // 1 de cada 3 frames desactivado → 32 ticks activos de 48.
  seedSplitProject({ disabledEvery: 3 })
  // Una edición identidad en la tira es lo que dispara el retiming en la app.
  useStore.getState().updateFrames('a1', (fs) => fs)

  const clip = useStore.getState().project.clips[0]
  assert.equal(clip.sourceTickDuration, undefined) // sigue al asset
  assert.ok(
    Math.abs(clip.duration - 32 / 12) < 1e-9,
    `duración ${clip.duration}, esperada ${32 / 12}`,
  )
  assert.ok(Math.abs(projectDuration(useStore.getState().project) - 32 / 12) < 1e-9)
})

test('los holds multiplican los ticks del clip que sigue al asset', () => {
  seedSplitProject({ hold: 3 })
  useStore.getState().updateFrames('a1', (fs) => fs)

  const clip = useStore.getState().project.clips[0]
  assert.ok(Math.abs(clip.duration - (48 * 3) / 12) < 1e-9)
})

test('retimeAvClip fija el span de vídeo y respeta la velocidad', () => {
  const video: Clip = {
    id: 'v',
    trackId: 'v1',
    kind: 'video',
    name: 'v',
    start: 0,
    duration: 4,
    speed: 2,
    sourceStartSec: 1,
    followAsset: false,
    sourceSpanSec: 4,
  }
  const retimed = retimeAvClip(video, 10)
  // 4 s de fuente a 2× ocupan 2 s de timeline.
  assert.ok(Math.abs(retimed.duration - 2) < 1e-9)
  assert.equal(retimed.sourceSpanSec, 4)
})
