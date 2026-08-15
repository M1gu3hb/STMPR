/**
 * Procedurally rendered stop-motion diorama — the built-in demo footage.
 *
 * Nothing here is fetched: the "photographs" are drawn with the 2D canvas API, so the
 * demo project opens instantly, works offline, and carries no licensing baggage.
 *
 * The scene is a tabletop set with two articulated toy figures. Poses are keyframed
 * and linearly interpolated, which is exactly how a stop-motion animator works — and
 * per-frame camera jitter plus exposure flicker reproduce the artefacts that make
 * real stop motion read as stop motion.
 */

const FLOOR_Y = 660
const TOTAL_FRAMES = 52

// ------------------------------------------------------------------ helpers

function noise(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453
  return x - Math.floor(x)
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t

interface Palette {
  main: string
  dark: string
  light: string
  accent: string
}

const BLUE: Palette = { main: '#3f6fd8', dark: '#1b325f', light: '#7ba4f0', accent: '#7fe6ff' }
const RED: Palette = { main: '#cf4a37', dark: '#5f1c14', light: '#f08a6d', accent: '#ffb757' }

interface Pose {
  x: number
  y: number
  facing: number
  lean: number
  headTilt: number
  shoulderNear: number
  elbowNear: number
  shoulderFar: number
  elbowFar: number
  hipNear: number
  kneeNear: number
  hipFar: number
  kneeFar: number
  scale: number
  squash: number
}

const STAND: Pose = {
  x: 0,
  y: FLOOR_Y,
  facing: 1,
  lean: 0,
  headTilt: 0,
  shoulderNear: 12,
  elbowNear: 18,
  shoulderFar: -8,
  elbowFar: 14,
  hipNear: 6,
  kneeNear: 6,
  hipFar: -6,
  kneeFar: 8,
  scale: 1.4,
  squash: 1,
}

interface Key {
  f: number
  p: Partial<Pose>
}

function poseAt(keys: Key[], base: Pose, frame: number): Pose {
  let prev = keys[0]
  let next = keys[keys.length - 1]
  for (let i = 0; i < keys.length - 1; i++) {
    if (frame >= keys[i].f && frame <= keys[i + 1].f) {
      prev = keys[i]
      next = keys[i + 1]
      break
    }
  }
  if (frame <= keys[0].f) {
    prev = keys[0]
    next = keys[0]
  }
  if (frame >= keys[keys.length - 1].f) {
    prev = keys[keys.length - 1]
    next = keys[keys.length - 1]
  }

  const span = next.f - prev.f
  const t = span <= 0 ? 0 : (frame - prev.f) / span
  const a = { ...base, ...prev.p }
  const b = { ...base, ...next.p }
  const out = { ...a }
  for (const k of Object.keys(base) as (keyof Pose)[]) {
    out[k] = lerp(a[k], b[k], t)
  }
  return out
}

// ------------------------------------------------------------------ figure

/** Draws a tapered capsule between two points, with a plastic-toy highlight. */
function capsule(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  w1: number,
  w2: number,
  pal: Palette,
) {
  const angle = Math.atan2(y2 - y1, x2 - x1)
  const len = Math.hypot(x2 - x1, y2 - y1)

  ctx.save()
  ctx.translate(x1, y1)
  ctx.rotate(angle)

  const grad = ctx.createLinearGradient(0, -w1, 0, w1)
  grad.addColorStop(0, pal.light)
  grad.addColorStop(0.45, pal.main)
  grad.addColorStop(1, pal.dark)
  ctx.fillStyle = grad

  ctx.beginPath()
  ctx.moveTo(0, -w1)
  ctx.lineTo(len, -w2)
  ctx.arc(len, 0, w2, -Math.PI / 2, Math.PI / 2)
  ctx.lineTo(0, w1)
  ctx.arc(0, 0, w1, Math.PI / 2, -Math.PI / 2)
  ctx.closePath()
  ctx.fill()

  // Specular streak along the top edge sells the moulded-plastic look.
  ctx.globalAlpha = 0.35
  ctx.fillStyle = pal.light
  ctx.beginPath()
  ctx.ellipse(len * 0.45, -w1 * 0.42, len * 0.34, w1 * 0.24, 0, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()
}

function joint(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, pal: Palette) {
  const g = ctx.createRadialGradient(x - r * 0.3, y - r * 0.3, r * 0.1, x, y, r)
  g.addColorStop(0, pal.light)
  g.addColorStop(1, pal.dark)
  ctx.fillStyle = g
  ctx.beginPath()
  ctx.arc(x, y, r, 0, Math.PI * 2)
  ctx.fill()
}

/** Follows a two-segment limb and returns the end point. */
function limb(
  ctx: CanvasRenderingContext2D,
  ox: number,
  oy: number,
  facing: number,
  a1: number,
  l1: number,
  a2: number,
  l2: number,
  w: number,
  pal: Palette,
): [number, number] {
  const r1 = (a1 * Math.PI) / 180
  const midX = ox + facing * Math.sin(r1) * l1
  const midY = oy + Math.cos(r1) * l1
  const r2 = ((a1 + a2) * Math.PI) / 180
  const endX = midX + facing * Math.sin(r2) * l2
  const endY = midY + Math.cos(r2) * l2

  capsule(ctx, ox, oy, midX, midY, w, w * 0.82, pal)
  capsule(ctx, midX, midY, endX, endY, w * 0.8, w * 0.62, pal)
  joint(ctx, midX, midY, w * 0.72, pal)
  return [endX, endY]
}

function shade(pal: Palette, amount: number): Palette {
  // Cheap atmospheric shading for limbs on the far side of the body.
  const mix = (hex: string) => {
    const n = parseInt(hex.slice(1), 16)
    const r = Math.round(((n >> 16) & 255) * amount)
    const g = Math.round(((n >> 8) & 255) * amount)
    const b = Math.round((n & 255) * amount)
    return `rgb(${r},${g},${b})`
  }
  return { main: mix(pal.main), dark: mix(pal.dark), light: mix(pal.light), accent: pal.accent }
}

function drawFigure(ctx: CanvasRenderingContext2D, pose: Pose, pal: Palette) {
  const s = pose.scale
  const upperArm = 30 * s
  const foreArm = 28 * s
  const thigh = 38 * s
  const shin = 36 * s
  const torsoH = 54 * s * pose.squash
  const torsoW = 20 * s
  const headR = 19 * s
  const limbW = 8.5 * s

  ctx.save()
  ctx.translate(pose.x, pose.y - (thigh + shin))
  // Pelvis is the origin; the whole upper body leans from here.

  const far = shade(pal, 0.62)

  // Far arm and leg first, so the torso overlaps them.
  const shoulderX = Math.sin((pose.lean * Math.PI) / 180) * -torsoH * pose.facing
  const shoulderY = -Math.cos((pose.lean * Math.PI) / 180) * torsoH

  limb(ctx, 0, 0, pose.facing, pose.hipFar, thigh, pose.kneeFar, shin, limbW, far)
  limb(
    ctx,
    shoulderX,
    shoulderY,
    pose.facing,
    pose.shoulderFar,
    upperArm,
    pose.elbowFar,
    foreArm,
    limbW * 0.9,
    far,
  )

  // Torso.
  ctx.save()
  ctx.rotate((-pose.lean * Math.PI) / 180)
  const bodyGrad = ctx.createLinearGradient(-torsoW, 0, torsoW, 0)
  bodyGrad.addColorStop(0, pal.light)
  bodyGrad.addColorStop(0.5, pal.main)
  bodyGrad.addColorStop(1, pal.dark)
  ctx.fillStyle = bodyGrad
  ctx.beginPath()
  ctx.roundRect(-torsoW, -torsoH, torsoW * 2, torsoH + 8 * s, [
    torsoW * 0.7,
    torsoW * 0.7,
    torsoW * 0.45,
    torsoW * 0.45,
  ])
  ctx.fill()

  // Chest plate detail.
  ctx.fillStyle = pal.dark
  ctx.globalAlpha = 0.55
  ctx.beginPath()
  ctx.roundRect(-torsoW * 0.55, -torsoH * 0.78, torsoW * 1.1, torsoH * 0.4, torsoW * 0.25)
  ctx.fill()
  ctx.globalAlpha = 1
  ctx.fillStyle = pal.accent
  ctx.beginPath()
  ctx.arc(0, -torsoH * 0.58, 4.2 * s, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()

  // Head.
  const headX = shoulderX + Math.sin(((pose.lean + pose.headTilt) * Math.PI) / 180) * -headR * 1.5 * pose.facing
  const headY = shoulderY - Math.cos(((pose.lean + pose.headTilt) * Math.PI) / 180) * headR * 1.5
  const headGrad = ctx.createRadialGradient(
    headX - headR * 0.35,
    headY - headR * 0.4,
    headR * 0.1,
    headX,
    headY,
    headR,
  )
  headGrad.addColorStop(0, pal.light)
  headGrad.addColorStop(0.65, pal.main)
  headGrad.addColorStop(1, pal.dark)
  ctx.fillStyle = headGrad
  ctx.beginPath()
  ctx.arc(headX, headY, headR, 0, Math.PI * 2)
  ctx.fill()

  // Visor, offset toward the facing direction.
  ctx.save()
  ctx.translate(headX, headY)
  ctx.rotate(((pose.lean + pose.headTilt) * Math.PI) / 180 * -0.6)
  ctx.fillStyle = '#0d1220'
  ctx.beginPath()
  ctx.roundRect(pose.facing > 0 ? -headR * 0.2 : -headR * 0.85, -headR * 0.32, headR * 1.05, headR * 0.42, headR * 0.2)
  ctx.fill()
  ctx.fillStyle = pal.accent
  ctx.globalAlpha = 0.9
  ctx.beginPath()
  ctx.roundRect(
    pose.facing > 0 ? -headR * 0.1 : -headR * 0.72,
    -headR * 0.24,
    headR * 0.6,
    headR * 0.14,
    headR * 0.08,
  )
  ctx.fill()
  ctx.restore()

  // Near leg and arm on top.
  limb(ctx, 0, 0, pose.facing, pose.hipNear, thigh, pose.kneeNear, shin, limbW, pal)
  joint(ctx, shoulderX, shoulderY, limbW * 0.95, pal)
  const [fistX, fistY] = limb(
    ctx,
    shoulderX,
    shoulderY,
    pose.facing,
    pose.shoulderNear,
    upperArm,
    pose.elbowNear,
    foreArm,
    limbW * 0.9,
    pal,
  )
  joint(ctx, fistX, fistY, limbW * 0.95, pal)

  ctx.restore()
}

function drawShadow(ctx: CanvasRenderingContext2D, pose: Pose) {
  // Fades and shrinks as the figure leaves the ground.
  const height = Math.max(0, FLOOR_Y - pose.y)
  const t = Math.min(1, height / 160)
  const w = 62 * pose.scale * (1 - t * 0.45)
  const alpha = 0.42 * (1 - t * 0.6)
  const g = ctx.createRadialGradient(pose.x, FLOOR_Y, 0, pose.x, FLOOR_Y, w)
  g.addColorStop(0, `rgba(10,6,4,${alpha})`)
  g.addColorStop(1, 'rgba(10,6,4,0)')
  ctx.fillStyle = g
  ctx.beginPath()
  ctx.ellipse(pose.x, FLOOR_Y, w, w * 0.24, 0, 0, Math.PI * 2)
  ctx.fill()
}

// ------------------------------------------------------------------ animation

/** Hero figure: runs in from the left, leaps, and lands a punch on frame 27. */
const HERO_KEYS: Key[] = [
  { f: 0, p: { x: 250, y: FLOOR_Y, lean: 14, hipNear: 34, kneeNear: 46, hipFar: -24, kneeFar: 40, shoulderNear: -34, elbowNear: 40, shoulderFar: 30, elbowFar: 30 } },
  { f: 4, p: { x: 300, y: FLOOR_Y - 8, lean: 18, hipNear: -30, kneeNear: 18, hipFar: 36, kneeFar: 62, shoulderNear: 38, elbowNear: 34, shoulderFar: -40, elbowFar: 46 } },
  { f: 8, p: { x: 356, y: FLOOR_Y, lean: 20, hipNear: 34, kneeNear: 54, hipFar: -30, kneeFar: 22, shoulderNear: -40, elbowNear: 44, shoulderFar: 36, elbowFar: 32 } },
  { f: 12, p: { x: 414, y: FLOOR_Y - 8, lean: 22, hipNear: -32, kneeNear: 16, hipFar: 38, kneeFar: 64, shoulderNear: 40, elbowNear: 32, shoulderFar: -42, elbowFar: 48 } },
  { f: 16, p: { x: 486, y: FLOOR_Y - 52, lean: 24, hipNear: -46, kneeNear: 74, hipFar: 26, kneeFar: 30, shoulderNear: -62, elbowNear: 66, shoulderFar: 52, elbowFar: 28 } },
  { f: 20, p: { x: 574, y: FLOOR_Y - 96, lean: 20, hipNear: -50, kneeNear: 86, hipFar: 20, kneeFar: 24, shoulderNear: -74, elbowNear: 78, shoulderFar: 58, elbowFar: 24 } },
  { f: 24, p: { x: 668, y: FLOOR_Y - 60, lean: 16, hipNear: -36, kneeNear: 60, hipFar: 30, kneeFar: 36, shoulderNear: -30, elbowNear: 46, shoulderFar: 44, elbowFar: 30 } },
  { f: 27, p: { x: 742, y: FLOOR_Y - 14, lean: 26, squash: 0.94, hipNear: -20, kneeNear: 34, hipFar: 44, kneeFar: 30, shoulderNear: 92, elbowNear: 2, shoulderFar: -48, elbowFar: 34 } },
  { f: 30, p: { x: 754, y: FLOOR_Y, lean: 22, hipNear: 8, kneeNear: 26, hipFar: 34, kneeFar: 26, shoulderNear: 76, elbowNear: 14, shoulderFar: -40, elbowFar: 40 } },
  { f: 36, p: { x: 748, y: FLOOR_Y, lean: 12, hipNear: 14, kneeNear: 22, hipFar: -14, kneeFar: 20, shoulderNear: 34, elbowNear: 52, shoulderFar: -20, elbowFar: 44 } },
  { f: 44, p: { x: 744, y: FLOOR_Y, lean: 8, hipNear: 10, kneeNear: 14, hipFar: -10, kneeFar: 14, shoulderNear: 26, elbowNear: 58, shoulderFar: -16, elbowFar: 48 } },
  { f: 51, p: { x: 744, y: FLOOR_Y, lean: 9, hipNear: 10, kneeNear: 14, hipFar: -10, kneeFar: 14, shoulderNear: 28, elbowNear: 56, shoulderFar: -18, elbowFar: 46 } },
]

/** Rival figure: guards, takes the hit on frame 27, is thrown back and recovers. */
const RIVAL_KEYS: Key[] = [
  { f: 0, p: { x: 900, y: FLOOR_Y, lean: -6, shoulderNear: 54, elbowNear: 62, shoulderFar: 44, elbowFar: 70, hipNear: 14, kneeNear: 18, hipFar: -18, kneeFar: 22 } },
  { f: 12, p: { x: 898, y: FLOOR_Y - 4, lean: -8, shoulderNear: 58, elbowNear: 58, shoulderFar: 48, elbowFar: 66, hipNear: 16, kneeNear: 22, hipFar: -20, kneeFar: 26 } },
  { f: 22, p: { x: 892, y: FLOOR_Y, lean: -14, shoulderNear: 64, elbowNear: 54, shoulderFar: 52, elbowFar: 62, hipNear: 20, kneeNear: 28, hipFar: -24, kneeFar: 30 } },
  { f: 27, p: { x: 906, y: FLOOR_Y - 6, lean: -34, squash: 0.9, headTilt: -26, shoulderNear: 26, elbowNear: 20, shoulderFar: 10, elbowFar: 24, hipNear: 30, kneeNear: 40, hipFar: -34, kneeFar: 18 } },
  { f: 31, p: { x: 1000, y: FLOOR_Y - 84, lean: -52, headTilt: -30, shoulderNear: -40, elbowNear: 10, shoulderFar: -58, elbowFar: 16, hipNear: 52, kneeNear: 70, hipFar: -46, kneeFar: 40 } },
  { f: 35, p: { x: 1088, y: FLOOR_Y - 40, lean: -44, headTilt: -18, shoulderNear: -20, elbowNear: 26, shoulderFar: -34, elbowFar: 30, hipNear: 44, kneeNear: 80, hipFar: -30, kneeFar: 56 } },
  { f: 38, p: { x: 1122, y: FLOOR_Y, lean: -30, squash: 0.88, headTilt: -10, shoulderNear: 18, elbowNear: 58, shoulderFar: 6, elbowFar: 62, hipNear: 46, kneeNear: 88, hipFar: -38, kneeFar: 74 } },
  { f: 44, p: { x: 1112, y: FLOOR_Y, lean: -18, shoulderNear: 40, elbowNear: 62, shoulderFar: 30, elbowFar: 66, hipNear: 28, kneeNear: 46, hipFar: -26, kneeFar: 40 } },
  { f: 51, p: { x: 1106, y: FLOOR_Y, lean: -10, shoulderNear: 52, elbowNear: 60, shoulderFar: 42, elbowFar: 64, hipNear: 18, kneeNear: 24, hipFar: -20, kneeFar: 26 } },
]

// ------------------------------------------------------------------ backdrop

let backdropCache: HTMLCanvasElement | null = null

/** The set is static, so it is painted once and reused for every frame. */
function getBackdrop(w: number, h: number): HTMLCanvasElement {
  if (backdropCache && backdropCache.width === w && backdropCache.height === h) return backdropCache

  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d')!

  // Painted sky backdrop.
  const sky = ctx.createLinearGradient(0, 0, 0, FLOOR_Y)
  sky.addColorStop(0, '#141033')
  sky.addColorStop(0.42, '#3c2350')
  sky.addColorStop(0.72, '#a04a3f')
  sky.addColorStop(1, '#e8913f')
  ctx.fillStyle = sky
  ctx.fillRect(0, 0, w, FLOOR_Y)

  // Sun glow near the horizon.
  const sun = ctx.createRadialGradient(w * 0.66, FLOOR_Y - 120, 0, w * 0.66, FLOOR_Y - 120, 340)
  sun.addColorStop(0, 'rgba(255,214,140,0.75)')
  sun.addColorStop(1, 'rgba(255,180,90,0)')
  ctx.fillStyle = sun
  ctx.fillRect(0, 0, w, FLOOR_Y)

  // Clouds — soft ellipses, deliberately low-contrast so they read as painted card.
  for (let i = 0; i < 16; i++) {
    const x = noise(i * 3.1) * w
    const y = 60 + noise(i * 7.7) * 260
    const rw = 80 + noise(i * 11.3) * 190
    const rh = rw * (0.16 + noise(i * 5.5) * 0.12)
    const g = ctx.createRadialGradient(x, y, 0, x, y, rw)
    const tint = noise(i * 2.2) > 0.5 ? '255,190,160' : '190,150,200'
    g.addColorStop(0, `rgba(${tint},${0.1 + noise(i) * 0.14})`)
    g.addColorStop(1, `rgba(${tint},0)`)
    ctx.fillStyle = g
    ctx.beginPath()
    ctx.ellipse(x, y, rw, rh, 0, 0, Math.PI * 2)
    ctx.fill()
  }

  // Ruined skyline silhouette — gives the set depth and scale.
  ctx.fillStyle = '#1a1226'
  for (let i = 0; i < 26; i++) {
    const bw = 30 + noise(i * 13.7) * 70
    const x = i * 52 - 20
    const bh = 60 + noise(i * 4.4) * 190
    ctx.globalAlpha = 0.9
    ctx.beginPath()
    ctx.moveTo(x, FLOOR_Y)
    ctx.lineTo(x, FLOOR_Y - bh)
    // Broken roof line.
    ctx.lineTo(x + bw * 0.4, FLOOR_Y - bh + noise(i * 9.1) * 26)
    ctx.lineTo(x + bw, FLOOR_Y - bh * (0.7 + noise(i * 3.3) * 0.3))
    ctx.lineTo(x + bw, FLOOR_Y)
    ctx.closePath()
    ctx.fill()
  }
  ctx.globalAlpha = 1

  // Haze over the skyline: atmospheric perspective.
  const haze = ctx.createLinearGradient(0, FLOOR_Y - 260, 0, FLOOR_Y)
  haze.addColorStop(0, 'rgba(232,145,63,0)')
  haze.addColorStop(1, 'rgba(232,145,63,0.42)')
  ctx.fillStyle = haze
  ctx.fillRect(0, FLOOR_Y - 260, w, 260)

  // Tabletop.
  const floor = ctx.createLinearGradient(0, FLOOR_Y, 0, h)
  floor.addColorStop(0, '#5a4232')
  floor.addColorStop(0.4, '#3f2e24')
  floor.addColorStop(1, '#241a15')
  ctx.fillStyle = floor
  ctx.fillRect(0, FLOOR_Y, w, h - FLOOR_Y)

  // Grain and pebbles on the surface.
  for (let i = 0; i < 900; i++) {
    const t = noise(i * 1.7)
    const y = FLOOR_Y + t * t * (h - FLOOR_Y)
    const x = noise(i * 5.9) * w
    const r = 0.5 + noise(i * 8.3) * 2.2 * (0.3 + t)
    ctx.fillStyle = `rgba(${noise(i * 2.7) > 0.5 ? '150,120,95' : '30,22,18'},${0.07 + noise(i * 3.7) * 0.2})`
    ctx.beginPath()
    ctx.ellipse(x, y, r, r * 0.6, 0, 0, Math.PI * 2)
    ctx.fill()
  }

  // A few larger rocks for scale.
  for (let i = 0; i < 7; i++) {
    const x = 80 + noise(i * 17.3) * (w - 160)
    const y = FLOOR_Y + 20 + noise(i * 23.1) * (h - FLOOR_Y - 40)
    const r = 10 + noise(i * 6.1) * 22
    const g = ctx.createLinearGradient(x - r, y - r, x + r, y + r)
    g.addColorStop(0, '#6b5240')
    g.addColorStop(1, '#2a1e18')
    ctx.fillStyle = g
    ctx.beginPath()
    ctx.ellipse(x, y, r, r * 0.62, noise(i) * 3, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = 'rgba(0,0,0,0.3)'
    ctx.beginPath()
    ctx.ellipse(x + r * 0.2, y + r * 0.4, r * 0.9, r * 0.22, 0, 0, Math.PI * 2)
    ctx.fill()
  }

  // Warm key light pooling where the action happens.
  const key = ctx.createRadialGradient(w * 0.45, FLOOR_Y - 60, 0, w * 0.45, FLOOR_Y - 60, w * 0.6)
  key.addColorStop(0, 'rgba(255,196,120,0.16)')
  key.addColorStop(1, 'rgba(255,196,120,0)')
  ctx.fillStyle = key
  ctx.fillRect(0, 0, w, h)

  backdropCache = c
  return c
}

// ------------------------------------------------------------------ shots

export interface Shot {
  /** Frame of the master animation this shot starts on. */
  offset: number
  frameCount: number
  /** Camera zoom; 1 = full set. */
  zoom: number
  /** Camera centre in scene coordinates. */
  cx: number
  cy: number
}

export const SHOT_WIDE: Shot = { offset: 0, frameCount: 48, zoom: 1, cx: 640, cy: 360 }
export const SHOT_IMPACT: Shot = { offset: 25, frameCount: 24, zoom: 1.85, cx: 880, cy: 470 }

/**
 * Renders one frame of the demo scene into `target`.
 * `index` is relative to the shot, not the master animation.
 */
export function renderDioramaFrame(index: number, target: HTMLCanvasElement, shot: Shot) {
  const ctx = target.getContext('2d')
  if (!ctx) return
  const w = target.width
  const h = target.height

  const masterFrame = Math.min(TOTAL_FRAMES - 1, shot.offset + index)
  const hero = poseAt(HERO_KEYS, STAND, masterFrame)
  const rival = poseAt(RIVAL_KEYS, { ...STAND, facing: -1 }, masterFrame)

  // Stop-motion camera jitter: the rig is never re-seated identically between shots.
  const jx = (noise(masterFrame * 1.7) - 0.5) * 3.2
  const jy = (noise(masterFrame * 3.9 + 11) - 0.5) * 2.6
  const jr = (noise(masterFrame * 5.3 + 31) - 0.5) * 0.0022

  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, w, h)

  // Scene is authored at 1280x720; scale to whatever the target is.
  const sx = w / 1280
  const sy = h / 720

  ctx.save()
  ctx.translate(w / 2, h / 2)
  ctx.scale(shot.zoom * sx, shot.zoom * sy)
  ctx.rotate(jr)
  ctx.translate(-shot.cx + jx, -shot.cy + jy)

  ctx.drawImage(getBackdrop(1280, 720), 0, 0)

  drawShadow(ctx, hero)
  drawShadow(ctx, rival)
  // Rival stands further back in the set, so it is drawn first.
  drawFigure(ctx, rival, RED)
  drawFigure(ctx, hero, BLUE)

  ctx.restore()

  // Exposure flicker — the classic stop-motion artefact.
  const flicker = (noise(masterFrame * 9.1 + 7) - 0.5) * 0.05
  ctx.fillStyle = flicker > 0 ? `rgba(255,240,220,${flicker})` : `rgba(0,0,0,${-flicker})`
  ctx.fillRect(0, 0, w, h)

  // Lens vignette.
  const vig = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.hypot(w, h) * 0.55)
  vig.addColorStop(0, 'rgba(0,0,0,0)')
  vig.addColorStop(1, 'rgba(0,0,0,0.5)')
  ctx.fillStyle = vig
  ctx.fillRect(0, 0, w, h)
}

// ------------------------------------------------------------------ green screen

const GREEN_KEYS: Key[] = [
  { f: 0, p: { x: 640, y: FLOOR_Y, lean: 4, shoulderNear: 24, elbowNear: 40, shoulderFar: -20, elbowFar: 36, hipNear: 8, kneeNear: 10, hipFar: -8, kneeFar: 12 } },
  { f: 6, p: { x: 640, y: FLOOR_Y, lean: 10, squash: 0.94, shoulderNear: -50, elbowNear: 84, shoulderFar: 46, elbowFar: 80, hipNear: 22, kneeNear: 44, hipFar: -22, kneeFar: 46 } },
  { f: 12, p: { x: 640, y: FLOOR_Y - 10, lean: -8, squash: 1.04, shoulderNear: -128, elbowNear: 26, shoulderFar: 124, elbowFar: 24, hipNear: 6, kneeNear: 8, hipFar: -6, kneeFar: 10 } },
  { f: 18, p: { x: 640, y: FLOOR_Y - 4, lean: -4, squash: 1.02, shoulderNear: -104, elbowNear: 34, shoulderFar: 100, elbowFar: 32, hipNear: 10, kneeNear: 14, hipFar: -10, kneeFar: 16 } },
  { f: 23, p: { x: 640, y: FLOOR_Y, lean: 2, shoulderNear: 20, elbowNear: 42, shoulderFar: -18, elbowFar: 38, hipNear: 8, kneeNear: 10, hipFar: -8, kneeFar: 12 } },
]

export const GREEN_FRAME_COUNT = 24

/**
 * A figure shot against a flat green backdrop — real footage for the chroma key tool
 * to work on, so the green-screen demo removes an actual green background.
 */
export function renderGreenScreenFrame(index: number, target: HTMLCanvasElement) {
  const ctx = target.getContext('2d')
  if (!ctx) return
  const w = target.width
  const h = target.height
  const frame = Math.min(GREEN_FRAME_COUNT - 1, index)

  ctx.setTransform(1, 0, 0, 1, 0, 0)

  // Studio green with the uneven lighting a real cyclorama has — this is what makes
  // the tolerance and softness controls visibly matter.
  ctx.fillStyle = '#00c93c'
  ctx.fillRect(0, 0, w, h)
  const lightPool = ctx.createRadialGradient(w * 0.5, h * 0.45, 0, w * 0.5, h * 0.45, w * 0.7)
  lightPool.addColorStop(0, 'rgba(120,255,160,0.30)')
  lightPool.addColorStop(1, 'rgba(0,90,30,0.34)')
  ctx.fillStyle = lightPool
  ctx.fillRect(0, 0, w, h)

  const pose = poseAt(GREEN_KEYS, STAND, frame)
  const jx = (noise(frame * 1.7) - 0.5) * 2.4
  const jy = (noise(frame * 3.9 + 11) - 0.5) * 2

  ctx.save()
  ctx.translate(w / 2, h / 2)
  ctx.scale(w / 1280, h / 720)
  ctx.translate(-640 + jx, -360 + jy)
  drawFigure(ctx, pose, BLUE)
  ctx.restore()
}
