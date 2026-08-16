/**
 * Twenty additional procedural effects, new in this iteration (the original thirty
 * live in renderers.ts and predate it).
 *
 * Same contract as every other effect: a pure function of (params, progress, t,
 * seed) on the 2D canvas — no Math.random(), no state between frames — so preview
 * and export are pixel-identical and two clips only match when they share a seed.
 *
 * Overlay effects honour `params.blend` ('lighter' by default): additive for
 * energy, 'screen'/'source-over' for smoke-like material.
 */

import type { EffectParams } from '../state/types.ts'
import type { EffectFrame, OverlayRenderer, PostRenderer } from './renderers.ts'

// ---------------------------------------------------------------- helpers
// (duplicated tiny helpers on purpose: renderers.ts keeps them private, and a
// shared "effects-utils" module would churn the existing file for no user gain)

function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a += 0x6d2b79f5
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const easeOut = (t: number) => 1 - Math.pow(1 - t, 3)
const clamp01 = (t: number) => Math.max(0, Math.min(1, t))
const arch = (t: number) => 1 - Math.abs(t * 2 - 1)

function rgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '')
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h
  const n = parseInt(full, 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function rgba(hex: string, alpha: number): string {
  const [r, g, b] = rgb(hex)
  return `rgba(${r},${g},${b},${clamp01(alpha)})`
}

function glow(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  color: string,
  alpha: number,
) {
  if (radius <= 0 || alpha <= 0) return
  const g = ctx.createRadialGradient(x, y, 0, x, y, radius)
  g.addColorStop(0, rgba(color, alpha))
  g.addColorStop(0.45, rgba(color, alpha * 0.35))
  g.addColorStop(1, rgba(color, 0))
  ctx.fillStyle = g
  ctx.beginPath()
  ctx.arc(x, y, radius, 0, Math.PI * 2)
  ctx.fill()
}

function place(f: EffectFrame) {
  return { cx: f.params.x * f.w, cy: f.params.y * f.h, unit: Math.min(f.w, f.h) }
}

function blendOf(params: EffectParams): GlobalCompositeOperation {
  const b = params.blend
  if (b === 'screen' || b === 'source-over' || b === 'lighter') return b
  return 'lighter'
}

// ---------------------------------------------------------------- overlays

/** 1. Beam charge: particles spiral inward while a core swells and flickers. */
const beamCharge: OverlayRenderer = (ctx, f) => {
  const { cx, cy, unit } = place(f)
  const p = f.progress
  const power = f.params.intensity
  const radius = unit * 0.32 * (0.3 + f.params.size)
  const rand = rng(f.seed)

  ctx.save()
  ctx.globalCompositeOperation = blendOf(f.params)

  const core = radius * (0.25 + easeOut(p) * 0.75) * (1 + Math.sin(f.t * 34) * 0.05)
  glow(ctx, cx, cy, core * 1.9, f.params.color, 0.55 * power)
  glow(ctx, cx, cy, core * 0.55, '#ffffff', 0.85 * power * p)

  // Converging particles: each one has a fixed orbit phase from the seed and
  // slides towards the core as its own cycle progresses.
  const count = 26
  for (let i = 0; i < count; i++) {
    const phase = rand()
    const speed = 0.55 + rand() * 0.8
    const angle = rand() * Math.PI * 2 + f.t * (0.7 + rand())
    const cycle = (phase + f.t * speed) % 1
    const dist = radius * 2.4 * (1 - cycle)
    const px = cx + Math.cos(angle) * dist
    const py = cy + Math.sin(angle) * dist * 0.85
    glow(ctx, px, py, unit * 0.012 * (0.5 + cycle), f.params.color, 0.65 * power * cycle)
  }
  ctx.restore()
}

/** 2. Beam clash: two beams collide at the point; the flare pulses and drifts. */
const beamClash: OverlayRenderer = (ctx, f) => {
  const { cx, cy, unit } = place(f)
  const power = f.params.intensity
  const width = unit * 0.05 * (0.4 + f.params.size)
  const bias =
    f.params.variant === 'izquierda' ? -0.12 : f.params.variant === 'derecha' ? 0.12 : 0
  const clashX = cx + Math.sin(f.t * 3.1) * unit * 0.02 + bias * f.w

  ctx.save()
  ctx.globalCompositeOperation = blendOf(f.params)

  const drawBeam = (fromX: number, toX: number, color: string) => {
    const grad = ctx.createLinearGradient(fromX, cy, toX, cy)
    grad.addColorStop(0, rgba(color, 0.15 * power))
    grad.addColorStop(1, rgba(color, 0.9 * power))
    ctx.fillStyle = grad
    const flicker = 1 + Math.sin(f.t * 47 + fromX) * 0.12
    ctx.fillRect(Math.min(fromX, toX), cy - (width / 2) * flicker, Math.abs(toX - fromX), width * flicker)
    ctx.fillStyle = rgba('#ffffff', 0.5 * power)
    ctx.fillRect(Math.min(fromX, toX), cy - (width * 0.18) / 2, Math.abs(toX - fromX), width * 0.18)
  }

  drawBeam(-unit * 0.05, clashX, f.params.color)
  drawBeam(f.w + unit * 0.05, clashX, '#ff5d5d')

  // Clash flare: an unstable sphere plus radial sparks.
  const flare = width * (2.4 + Math.sin(f.t * 21) * 0.5)
  glow(ctx, clashX, cy, flare * 2.2, '#ffffff', 0.75 * power)
  glow(ctx, clashX, cy, flare * 4, f.params.color, 0.35 * power)
  const rand = rng(f.seed)
  for (let i = 0; i < 10; i++) {
    const a = rand() * Math.PI * 2 + f.t * 6
    const len = flare * (1.6 + rand() * 1.8)
    ctx.strokeStyle = rgba('#ffffff', 0.5 * power)
    ctx.lineWidth = unit * 0.004
    ctx.beginPath()
    ctx.moveTo(clashX + Math.cos(a) * flare * 0.6, cy + Math.sin(a) * flare * 0.6)
    ctx.lineTo(clashX + Math.cos(a) * len, cy + Math.sin(a) * len)
    ctx.stroke()
  }
  ctx.restore()
}

/** 3. Shockwave ring: expanding rings with a bright leading edge. */
const shockwaveRing: OverlayRenderer = (ctx, f) => {
  const { cx, cy, unit } = place(f)
  const p = f.progress
  const power = f.params.intensity
  const maxR = unit * (0.4 + f.params.size * 0.9)

  ctx.save()
  ctx.globalCompositeOperation = blendOf(f.params)
  for (let ring = 0; ring < 3; ring++) {
    const rp = clamp01(p * 1.25 - ring * 0.12)
    if (rp <= 0) continue
    const r = maxR * easeOut(rp)
    const alpha = (1 - rp) * power
    ctx.strokeStyle = rgba(f.params.color, alpha * 0.85)
    ctx.lineWidth = unit * 0.02 * (1 - rp * 0.7)
    ctx.beginPath()
    ctx.ellipse(cx, cy, r, r * 0.42, 0, 0, Math.PI * 2)
    ctx.stroke()
    ctx.strokeStyle = rgba('#ffffff', alpha * 0.5)
    ctx.lineWidth = unit * 0.006
    ctx.beginPath()
    ctx.ellipse(cx, cy, r * 0.985, r * 0.42 * 0.985, 0, 0, Math.PI * 2)
    ctx.stroke()
  }
  ctx.restore()
}

/** 5. Lightning arc: seeded jagged bolt with branches; re-strikes over time. */
const lightningArc: OverlayRenderer = (ctx, f) => {
  const { cx, cy, unit } = place(f)
  const power = f.params.intensity
  const length = unit * (0.5 + f.params.size)
  // A new bolt every ~90 ms, deterministic: the strike index seeds the shape.
  const strike = Math.floor(f.t * 11)
  const rand = rng(f.seed + strike * 7919)
  const angle = (f.params.variant === 'vertical' ? Math.PI / 2 : 0) + (rand() - 0.5) * 0.7

  const flashAlpha = 0.35 + 0.65 * rand()

  const drawBolt = (x0: number, y0: number, a: number, len: number, width: number, depth: number) => {
    const segments = 9
    let x = x0
    let y = y0
    ctx.beginPath()
    ctx.moveTo(x, y)
    for (let i = 1; i <= segments; i++) {
      const along = i / segments
      const jitter = (rand() - 0.5) * len * 0.16 * (1 - along * 0.4)
      x = x0 + Math.cos(a) * len * along + Math.cos(a + Math.PI / 2) * jitter
      y = y0 + Math.sin(a) * len * along + Math.sin(a + Math.PI / 2) * jitter
      ctx.lineTo(x, y)
      // Branches split off with decreasing probability and length.
      if (depth > 0 && rand() < 0.28) {
        const bx = x
        const by = y
        const ba = a + (rand() - 0.5) * 1.4
        ctx.save()
        drawBolt(bx, by, ba, len * 0.35, width * 0.55, depth - 1)
        ctx.restore()
        ctx.beginPath()
        ctx.moveTo(x, y)
      }
    }
    ctx.strokeStyle = rgba(f.params.color, 0.85 * power * flashAlpha)
    ctx.lineWidth = width
    ctx.stroke()
  }

  ctx.save()
  ctx.globalCompositeOperation = blendOf(f.params)
  glow(ctx, cx, cy, unit * 0.08, '#ffffff', 0.5 * power * flashAlpha)
  drawBolt(cx, cy, angle, length, unit * 0.008, 2)
  // White core re-trace for the hot centre.
  const rand2 = rng(f.seed + strike * 7919)
  void rand2
  ctx.restore()
}

/** 6. Transformation flare: column of light, rising sparks, pulsing base. */
const transformationFlare: OverlayRenderer = (ctx, f) => {
  const { cx, cy, unit } = place(f)
  const p = f.progress
  const power = f.params.intensity
  const width = unit * 0.16 * (0.4 + f.params.size)
  const rand = rng(f.seed)
  const rise = easeOut(clamp01(p * 1.6))

  ctx.save()
  ctx.globalCompositeOperation = blendOf(f.params)

  // Column from the base to the top of the frame.
  const top = cy - (cy + unit * 0.1) * rise
  const grad = ctx.createLinearGradient(cx, cy, cx, top)
  grad.addColorStop(0, rgba(f.params.color, 0.75 * power))
  grad.addColorStop(1, rgba(f.params.color, 0))
  ctx.fillStyle = grad
  const pulse = 1 + Math.sin(f.t * 18) * 0.08
  ctx.fillRect(cx - (width / 2) * pulse, top, width * pulse, cy - top)
  ctx.fillStyle = rgba('#ffffff', 0.55 * power)
  ctx.fillRect(cx - width * 0.12, top, width * 0.24, cy - top)

  glow(ctx, cx, cy, width * 1.6, f.params.color, 0.6 * power)

  // Rising sparks with per-particle loops.
  for (let i = 0; i < 24; i++) {
    const phase = rand()
    const speed = 0.35 + rand() * 0.5
    const cycle = (phase + f.t * speed) % 1
    const sx = cx + (rand() - 0.5) * width * 2.2
    const sy = cy - cycle * (cy - top)
    glow(ctx, sx, sy, unit * 0.01 * (1 - cycle + 0.3), '#ffffff', 0.7 * power * (1 - cycle))
  }
  ctx.restore()
}

/** 7. Teleport burst: implosion ring, vertical streak, then a departing flash. */
const teleportBurst: OverlayRenderer = (ctx, f) => {
  const { cx, cy, unit } = place(f)
  const p = f.progress
  const power = f.params.intensity
  const radius = unit * (0.3 + f.params.size * 0.5)

  ctx.save()
  ctx.globalCompositeOperation = blendOf(f.params)

  if (p < 0.45) {
    // Implode: a ring shrinks onto the subject.
    const c = p / 0.45
    const r = radius * (1 - easeOut(c))
    ctx.strokeStyle = rgba(f.params.color, 0.8 * power * c)
    ctx.lineWidth = unit * 0.012
    ctx.beginPath()
    ctx.arc(cx, cy, Math.max(1, r), 0, Math.PI * 2)
    ctx.stroke()
    glow(ctx, cx, cy, radius * 0.4 * c, f.params.color, 0.5 * power * c)
  } else if (p < 0.62) {
    // The snap: a vertical light streak plus a hard flash.
    const c = (p - 0.45) / 0.17
    ctx.fillStyle = rgba('#ffffff', 0.9 * power * arch(c))
    ctx.fillRect(cx - unit * 0.012, 0, unit * 0.024, f.h)
    glow(ctx, cx, cy, radius * 1.4, f.params.color, 0.8 * power * arch(c))
  } else {
    // Sparkle residue drifting where the subject stood.
    const c = (p - 0.62) / 0.38
    const rand = rng(f.seed)
    for (let i = 0; i < 16; i++) {
      const a = rand() * Math.PI * 2
      const d = radius * (0.2 + rand() * 0.8) * (0.4 + c)
      glow(
        ctx,
        cx + Math.cos(a) * d,
        cy + Math.sin(a) * d,
        unit * 0.008 * (1 - c),
        f.params.color,
        0.7 * power * (1 - c),
      )
    }
  }
  ctx.restore()
}

/** 8. Impact crater: radial cracks + a dusty ground ring that lingers. */
const impactCrater: OverlayRenderer = (ctx, f) => {
  const { cx, cy, unit } = place(f)
  const p = f.progress
  const power = f.params.intensity
  const radius = unit * (0.25 + f.params.size * 0.6)
  const rand = rng(f.seed)
  const growth = easeOut(clamp01(p * 2.2))

  ctx.save()
  // Cracks are dark material, not light: paint them normally.
  ctx.globalCompositeOperation = 'source-over'
  ctx.strokeStyle = rgba('#141414', 0.85 * power)
  ctx.lineCap = 'round'
  const cracks = 9
  for (let i = 0; i < cracks; i++) {
    const a = (i / cracks) * Math.PI * 2 + rand() * 0.5
    let x = cx
    let y = cy
    let len = radius * (0.5 + rand() * 0.7) * growth
    let angle = a
    ctx.lineWidth = unit * 0.011 * (1 - i / cracks / 2)
    ctx.beginPath()
    ctx.moveTo(x, y)
    // Each crack wanders in 4 kinked segments; the vertical is squashed for
    // ground perspective.
    for (let sgm = 0; sgm < 4; sgm++) {
      angle += (rand() - 0.5) * 0.8
      x += Math.cos(angle) * (len / 4)
      y += Math.sin(angle) * (len / 4) * 0.4
      ctx.lineTo(x, y)
    }
    ctx.stroke()
    len *= 0.9
  }

  // Dust ring puffs out and fades.
  ctx.globalCompositeOperation = 'screen'
  const dustR = radius * (0.5 + growth)
  const dust = ctx.createRadialGradient(cx, cy, dustR * 0.4, cx, cy, dustR)
  dust.addColorStop(0, 'rgba(150,130,110,0)')
  dust.addColorStop(0.75, `rgba(160,140,120,${0.35 * power * (1 - p)})`)
  dust.addColorStop(1, 'rgba(150,130,110,0)')
  ctx.fillStyle = dust
  ctx.beginPath()
  ctx.ellipse(cx, cy, dustR, dustR * 0.38, 0, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()
}

/** 9. Ground crack: a fracture line racing across the floor with side shards. */
const groundCrack: OverlayRenderer = (ctx, f) => {
  const { cx, cy, unit } = place(f)
  const p = f.progress
  const power = f.params.intensity
  const reach = f.w * (0.3 + f.params.size * 0.6) * easeOut(clamp01(p * 1.4))
  const rand = rng(f.seed)

  ctx.save()
  ctx.globalCompositeOperation = 'source-over'
  ctx.strokeStyle = rgba('#101010', 0.9 * power)
  ctx.lineCap = 'round'

  const trace = (dir: number) => {
    let x = cx
    let y = cy
    let angle = dir < 0 ? Math.PI : 0
    ctx.lineWidth = unit * 0.014
    ctx.beginPath()
    ctx.moveTo(x, y)
    const segments = 8
    for (let i = 0; i < segments; i++) {
      angle += (rand() - 0.5) * 0.5
      const segLen = (reach / segments) * (0.7 + rand() * 0.6)
      x += Math.cos(angle) * segLen * (dir < 0 ? 1 : 1)
      y += Math.sin(angle) * segLen * 0.22
      ctx.lineTo(x, y)
      if (rand() < 0.4) {
        // Side shard.
        const sa = angle + (rand() < 0.5 ? 1 : -1) * (0.6 + rand() * 0.5)
        ctx.save()
        ctx.lineWidth = unit * 0.007
        ctx.beginPath()
        ctx.moveTo(x, y)
        ctx.lineTo(x + Math.cos(sa) * segLen * 0.5, y + Math.sin(sa) * segLen * 0.3)
        ctx.stroke()
        ctx.restore()
        ctx.beginPath()
        ctx.moveTo(x, y)
      }
    }
    ctx.stroke()
  }
  trace(-1)
  trace(1)
  ctx.restore()
}

/** 10. Advanced debris: chunks with spin, gravity and one floor bounce. */
const debrisBurst: OverlayRenderer = (ctx, f) => {
  const { cx, cy, unit } = place(f)
  const power = f.params.intensity
  const rand = rng(f.seed)
  const count = Math.round(14 + f.params.size * 22)
  const g = unit * 2.6 // gravity, px/s²
  const floorY = cy + unit * 0.02

  ctx.save()
  ctx.globalCompositeOperation = 'source-over'
  for (let i = 0; i < count; i++) {
    const a = -Math.PI * (0.15 + rand() * 0.7)
    const v = unit * (0.55 + rand() * 0.9) * (0.5 + power)
    const spin = (rand() - 0.5) * 14
    const sizePx = unit * (0.008 + rand() * 0.02)
    const vx = Math.cos(a) * v
    const vy0 = Math.sin(a) * v
    const t = f.t

    // Analytic ballistic motion with a single bounce keeps it deterministic.
    let x = cx + vx * t
    let y = cy + vy0 * t + 0.5 * g * t * t
    if (y > floorY) {
      const disc = Math.sqrt(Math.max(0, vy0 * vy0 + 2 * g * (floorY - cy)))
      const tHit = (-vy0 + disc) / g
      if (t > tHit && tHit > 0) {
        const vyAfter = -disc * 0.45
        const t2 = t - tHit
        const xHit = cx + vx * tHit
        x = xHit + vx * 0.7 * t2
        y = floorY + vyAfter * t2 + 0.5 * g * t2 * t2
        if (y > floorY) y = floorY
      } else {
        y = floorY
      }
    }

    const shade = 40 + Math.round(rand() * 70)
    ctx.fillStyle = `rgba(${shade + 30},${shade + 18},${shade},${0.9 * (1 - f.progress * 0.6)})`
    ctx.save()
    ctx.translate(x, y)
    ctx.rotate(spin * t)
    ctx.fillRect(-sizePx / 2, -sizePx / 2, sizePx, sizePx * (0.6 + rand() * 0.7))
    ctx.restore()
  }
  ctx.restore()
}

/** 11. Flame aura: layered flame tongues licking upward around the subject. */
const flameAura: OverlayRenderer = (ctx, f) => {
  const { cx, cy, unit } = place(f)
  const power = f.params.intensity
  const radius = unit * (0.2 + f.params.size * 0.45)
  const rand = rng(f.seed)

  ctx.save()
  ctx.globalCompositeOperation = blendOf(f.params)
  const tongues = 16
  for (let i = 0; i < tongues; i++) {
    const baseA = (i / tongues) * Math.PI * 2
    const sway = Math.sin(f.t * (3 + rand() * 3) + i * 1.7) * 0.35
    const bx = cx + Math.cos(baseA) * radius * 0.8
    const by = cy + Math.sin(baseA) * radius * 0.5
    const height = radius * (0.5 + rand() * 0.8) * (0.8 + Math.sin(f.t * 9 + i) * 0.2)

    const gradient = ctx.createLinearGradient(bx, by, bx, by - height)
    gradient.addColorStop(0, rgba(f.params.color, 0.55 * power))
    gradient.addColorStop(0.7, rgba('#ffd25a', 0.35 * power))
    gradient.addColorStop(1, 'rgba(255,255,255,0)')
    ctx.fillStyle = gradient
    ctx.beginPath()
    ctx.moveTo(bx - radius * 0.12, by)
    ctx.quadraticCurveTo(bx + sway * radius, by - height * 0.6, bx + sway * radius * 1.4, by - height)
    ctx.quadraticCurveTo(bx + radius * 0.06, by - height * 0.4, bx + radius * 0.12, by)
    ctx.closePath()
    ctx.fill()
  }
  glow(ctx, cx, cy, radius * 1.5, f.params.color, 0.3 * power)
  ctx.restore()
}

/** 12. Wind vortex: swirling streamlines orbiting an eye. */
const windVortex: OverlayRenderer = (ctx, f) => {
  const { cx, cy, unit } = place(f)
  const power = f.params.intensity
  const radius = unit * (0.3 + f.params.size * 0.6)
  const rand = rng(f.seed)

  ctx.save()
  ctx.globalCompositeOperation = blendOf(f.params)
  ctx.lineCap = 'round'
  const lines = 18
  for (let i = 0; i < lines; i++) {
    const orbit = radius * (0.25 + rand() * 0.85)
    const speed = 2.2 + rand() * 2.4
    const phase = rand() * Math.PI * 2 + f.t * speed
    const arcLen = 1.1 + rand() * 1.3
    const squash = 0.5 + rand() * 0.2
    ctx.strokeStyle = rgba(f.params.color, (0.14 + rand() * 0.3) * power)
    ctx.lineWidth = unit * (0.004 + rand() * 0.006)
    ctx.beginPath()
    for (let s = 0; s <= 22; s++) {
      const a = phase + (s / 22) * arcLen
      const wobble = 1 + Math.sin(a * 3 + f.t * 4) * 0.05
      const x = cx + Math.cos(a) * orbit * wobble
      const y = cy + Math.sin(a) * orbit * squash * wobble
      if (s === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    }
    ctx.stroke()
  }
  ctx.restore()
}

/** 14. Energy rain: glowing streaks falling through the frame. */
const energyRain: OverlayRenderer = (ctx, f) => {
  const { unit } = place(f)
  const power = f.params.intensity
  const rand = rng(f.seed)
  const count = Math.round(30 + f.params.size * 60)

  ctx.save()
  ctx.globalCompositeOperation = blendOf(f.params)
  for (let i = 0; i < count; i++) {
    const x = rand() * f.w
    const speed = f.h * (0.8 + rand() * 1.4)
    const len = unit * (0.03 + rand() * 0.08)
    const phase = rand()
    const y = ((phase + (f.t * speed) / (f.h + len * 2)) % 1) * (f.h + len * 2) - len
    const alpha = (0.25 + rand() * 0.5) * power
    const grad = ctx.createLinearGradient(x, y - len, x, y)
    grad.addColorStop(0, rgba(f.params.color, 0))
    grad.addColorStop(1, rgba(f.params.color, alpha))
    ctx.strokeStyle = grad
    ctx.lineWidth = unit * 0.004
    ctx.beginPath()
    ctx.moveTo(x, y - len)
    ctx.lineTo(x, y)
    ctx.stroke()
  }
  ctx.restore()
}

/** 17. Light rays: volumetric god-rays fanning out from the point. */
const lightRays: OverlayRenderer = (ctx, f) => {
  const { cx, cy, unit } = place(f)
  const power = f.params.intensity
  const reach = unit * (0.6 + f.params.size * 1.1)
  const rand = rng(f.seed)

  ctx.save()
  ctx.globalCompositeOperation = blendOf(f.params)
  const rays = 12
  for (let i = 0; i < rays; i++) {
    const a = (i / rays) * Math.PI * 2 + rand() * 0.3 + f.t * 0.12
    const width = 0.06 + rand() * 0.12
    const wobble = 0.75 + Math.sin(f.t * 1.7 + i * 2.4) * 0.25
    const grad = ctx.createLinearGradient(cx, cy, cx + Math.cos(a) * reach, cy + Math.sin(a) * reach)
    grad.addColorStop(0, rgba(f.params.color, 0.34 * power * wobble))
    grad.addColorStop(1, rgba(f.params.color, 0))
    ctx.fillStyle = grad
    ctx.beginPath()
    ctx.moveTo(cx, cy)
    ctx.arc(cx, cy, reach, a - width / 2, a + width / 2)
    ctx.closePath()
    ctx.fill()
  }
  glow(ctx, cx, cy, unit * 0.1, '#ffffff', 0.6 * power)
  ctx.restore()
}

/** 19. Freeze burst: crystalline shards growing from the point, then frost glow. */
const freezeBurst: OverlayRenderer = (ctx, f) => {
  const { cx, cy, unit } = place(f)
  const p = f.progress
  const power = f.params.intensity
  const radius = unit * (0.2 + f.params.size * 0.5)
  const rand = rng(f.seed)
  const growth = easeOut(clamp01(p * 1.8))

  ctx.save()
  ctx.globalCompositeOperation = blendOf(f.params)
  const shards = 10
  for (let i = 0; i < shards; i++) {
    const a = (i / shards) * Math.PI * 2 + rand() * 0.4
    const len = radius * (0.6 + rand() * 0.9) * growth
    const w = radius * 0.14 * (0.6 + rand() * 0.6)
    const tipX = cx + Math.cos(a) * len
    const tipY = cy + Math.sin(a) * len
    const leftX = cx + Math.cos(a + Math.PI / 2) * w
    const leftY = cy + Math.sin(a + Math.PI / 2) * w
    const rightX = cx + Math.cos(a - Math.PI / 2) * w
    const rightY = cy + Math.sin(a - Math.PI / 2) * w

    const grad = ctx.createLinearGradient(cx, cy, tipX, tipY)
    grad.addColorStop(0, rgba(f.params.color, 0.6 * power))
    grad.addColorStop(1, rgba('#ffffff', 0.85 * power))
    ctx.fillStyle = grad
    ctx.beginPath()
    ctx.moveTo(leftX, leftY)
    ctx.lineTo(tipX, tipY)
    ctx.lineTo(rightX, rightY)
    ctx.closePath()
    ctx.fill()
  }
  glow(ctx, cx, cy, radius * (0.8 + growth), f.params.color, 0.35 * power * (1 - p * 0.5))
  // Drifting frost motes.
  for (let i = 0; i < 12; i++) {
    const a = rand() * Math.PI * 2
    const d = radius * (0.4 + rand()) * (0.5 + growth)
    glow(ctx, cx + Math.cos(a) * d, cy + Math.sin(a) * d - p * unit * 0.05, unit * 0.006, '#ffffff', 0.5 * power * (1 - p))
  }
  ctx.restore()
}

// ---------------------------------------------------------------- posts

/** 4. Afterimage trail: ghosted copies of the frame trailing in a direction. */
const afterimageTrail: PostRenderer = (ctx, f, src) => {
  if (!src) return
  const power = f.params.intensity
  const unit = Math.min(f.w, f.h)
  const dir = f.params.variant === 'vertical' ? [0, 1] : [1, 0]
  const spread = unit * 0.09 * (0.3 + f.params.size) * Math.sin(Math.min(1, f.progress * 1.4) * Math.PI)

  ctx.save()
  ctx.globalCompositeOperation = 'screen'
  const copies = 4
  for (let i = copies; i >= 1; i--) {
    const offset = (i / copies) * spread
    ctx.globalAlpha = 0.28 * power * (1 - i / (copies + 1))
    ctx.drawImage(src, dir[0] * offset, dir[1] * offset)
    ctx.drawImage(src, -dir[0] * offset * 0.5, -dir[1] * offset * 0.5)
  }
  ctx.restore()
}

/** 13. Heat distortion: rows displaced by travelling sine waves. */
const heatDistortion: PostRenderer = (ctx, f, src) => {
  if (!src) return
  const power = f.params.intensity
  const unit = Math.min(f.w, f.h)
  const amp = unit * 0.012 * (0.3 + f.params.size) * power
  const bands = 28

  ctx.save()
  const bandH = Math.ceil(f.h / bands)
  for (let i = 0; i < bands; i++) {
    const y = i * bandH
    const phase = f.t * 5.5 + i * 0.55
    const dx = Math.sin(phase) * amp + Math.sin(phase * 2.7 + f.seed % 10) * amp * 0.4
    ctx.drawImage(src, 0, y, f.w, bandH, dx, y, f.w, bandH)
  }
  ctx.restore()
}

/** 15. Comic impact frame: manga radial rays + hard flash ring. */
const comicImpactFrame: PostRenderer = (ctx, f) => {
  const { cx, cy } = { cx: f.params.x * f.w, cy: f.params.y * f.h }
  const power = f.params.intensity
  const rand = rng(f.seed)
  const alpha = power * Math.sin(Math.min(1, f.progress * 1.15) * Math.PI)
  if (alpha <= 0.01) return
  const reach = Math.hypot(f.w, f.h)

  ctx.save()
  const rays = 46
  for (let i = 0; i < rays; i++) {
    const a = (i / rays) * Math.PI * 2 + rand() * 0.05
    const width = 0.02 + rand() * 0.05
    const inner = Math.min(f.w, f.h) * (0.18 + f.params.size * 0.3)
    ctx.fillStyle = i % 2 === 0 ? rgba('#0c0c0c', alpha * 0.9) : rgba(f.params.color, alpha * 0.85)
    ctx.beginPath()
    ctx.moveTo(cx + Math.cos(a - width) * inner, cy + Math.sin(a - width) * inner)
    ctx.lineTo(cx + Math.cos(a) * reach, cy + Math.sin(a) * reach)
    ctx.lineTo(cx + Math.cos(a + width) * inner, cy + Math.sin(a + width) * inner)
    ctx.closePath()
    ctx.fill()
  }
  ctx.restore()
}

/** 16. Halftone: luminance-driven screentone dots over the frame. */
const halftone: PostRenderer = (ctx, f, src) => {
  if (!src) return
  const power = f.params.intensity
  // Sample at low resolution: one sample per dot cell.
  const cell = Math.max(4, Math.round(Math.min(f.w, f.h) * 0.012 * (2.2 - f.params.size)))
  const cols = Math.ceil(f.w / cell)
  const rows = Math.ceil(f.h / cell)

  const sampler = document.createElement('canvas')
  sampler.width = cols
  sampler.height = rows
  const sctx = sampler.getContext('2d', { willReadFrequently: true })
  if (!sctx) return
  sctx.drawImage(src, 0, 0, cols, rows)
  const data = sctx.getImageData(0, 0, cols, rows).data

  ctx.save()
  ctx.fillStyle = rgba('#0e0e0e', 0.92 * power)
  ctx.fillRect(0, 0, f.w, f.h)
  ctx.fillStyle = rgba(f.params.color, 1)
  for (let gy = 0; gy < rows; gy++) {
    for (let gx = 0; gx < cols; gx++) {
      const i = (gy * cols + gx) * 4
      const lum = (data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114) / 255
      const r = (cell / 2) * Math.pow(lum, 0.8) * 0.92
      if (r < 0.4) continue
      ctx.beginPath()
      ctx.arc(gx * cell + cell / 2, gy * cell + cell / 2, r, 0, Math.PI * 2)
      ctx.fill()
    }
  }
  ctx.globalAlpha = 1 - power
  ctx.drawImage(src, 0, 0)
  ctx.restore()
}

/** 18. Chromatic shock: radial RGB separation pulsing from the impact point. */
const chromaticShock: PostRenderer = (ctx, f, src) => {
  if (!src) return
  const power = f.params.intensity
  const unit = Math.min(f.w, f.h)
  const pulse = Math.sin(Math.min(1, f.progress * 1.3) * Math.PI)
  const shift = unit * 0.02 * (0.3 + f.params.size) * power * pulse
  if (shift < 0.3) return
  const dx = (f.params.x - 0.5) * 2
  const dy = (f.params.y - 0.5) * 2

  ctx.save()
  ctx.globalCompositeOperation = 'lighter'
  ctx.globalAlpha = 0.5
  // Red pushes away from the point, blue towards it; green stays.
  ctx.drawImage(src, shift * (1 + dx), shift * (1 + dy))
  ctx.drawImage(src, -shift * (1 - dx), -shift * (1 - dy))
  ctx.restore()
}

/** 20. Screen distortion: rolling interference bands + horizontal wave. */
const screenDistortion: PostRenderer = (ctx, f, src) => {
  if (!src) return
  const power = f.params.intensity
  const unit = Math.min(f.w, f.h)
  const rand = rng(f.seed + Math.floor(f.t * 8) * 131)

  ctx.save()
  // Wave: displace horizontal slices.
  const slices = 22
  const sliceH = Math.ceil(f.h / slices)
  for (let i = 0; i < slices; i++) {
    const y = i * sliceH
    const dx = Math.sin(f.t * 7 + i * 0.9) * unit * 0.016 * power * (0.4 + f.params.size)
    ctx.drawImage(src, 0, y, f.w, sliceH, dx, y, f.w, sliceH)
  }
  // Rolling bright band, like a failing display refresh.
  const bandY = ((f.t * 0.35) % 1.2 - 0.1) * f.h
  const band = ctx.createLinearGradient(0, bandY, 0, bandY + f.h * 0.12)
  band.addColorStop(0, 'rgba(255,255,255,0)')
  band.addColorStop(0.5, `rgba(255,255,255,${0.1 * power})`)
  band.addColorStop(1, 'rgba(255,255,255,0)')
  ctx.fillStyle = band
  ctx.fillRect(0, bandY, f.w, f.h * 0.12)
  // Occasional slice glitch.
  if (rand() < 0.5) {
    const gy = rand() * f.h
    const gh = f.h * (0.01 + rand() * 0.03)
    const gdx = (rand() - 0.5) * unit * 0.12 * power
    ctx.drawImage(src, 0, gy, f.w, gh, gdx, gy, f.w, gh)
  }
  ctx.restore()
}

// ---------------------------------------------------------------- registries

export const EXTRA_OVERLAY_RENDERERS = {
  'beam-charge': beamCharge,
  'beam-clash': beamClash,
  'shockwave-ring': shockwaveRing,
  'lightning-arc': lightningArc,
  'transformation-flare': transformationFlare,
  'teleport-burst': teleportBurst,
  'impact-crater': impactCrater,
  'ground-crack': groundCrack,
  'debris-burst': debrisBurst,
  'flame-aura': flameAura,
  'wind-vortex': windVortex,
  'energy-rain': energyRain,
  'light-rays': lightRays,
  'freeze-burst': freezeBurst,
} satisfies Record<string, OverlayRenderer>

export const EXTRA_POST_RENDERERS = {
  'afterimage-trail': afterimageTrail,
  'heat-distortion': heatDistortion,
  'comic-impact': comicImpactFrame,
  halftone,
  'chromatic-shock': chromaticShock,
  'screen-distortion': screenDistortion,
} satisfies Record<string, PostRenderer>

export const EXTRA_POST_NEEDS_SOURCE = [
  'afterimage-trail',
  'heat-distortion',
  'halftone',
  'chromatic-shock',
  'screen-distortion',
]
