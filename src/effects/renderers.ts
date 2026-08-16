/**
 * Effect renderers.
 *
 * Every effect is a pure function of (params, progress) drawn with the 2D canvas API.
 * There is no physics simulation and no shader pipeline — each preset is a small,
 * self-contained recipe. That is deliberate: presets can be swapped for a heavier
 * implementation later without touching the compositor, because the only contract is
 * this signature.
 *
 * Randomness is seeded from the clip id, so a given frame always renders identically.
 * Preview and export therefore match exactly.
 */

import type { EffectParams } from '../state/types.ts'
import {
  EXTRA_OVERLAY_RENDERERS,
  EXTRA_POST_NEEDS_SOURCE,
  EXTRA_POST_RENDERERS,
} from './renderersExtra.ts'

export interface EffectFrame {
  params: EffectParams
  /** 0..1 across the effect clip. */
  progress: number
  /** Seconds elapsed since the effect started. */
  t: number
  w: number
  h: number
  seed: number
}

export interface CameraState {
  x: number
  y: number
  scale: number
  rotation: number
  blur: number
}

export type OverlayRenderer = (ctx: CanvasRenderingContext2D, f: EffectFrame) => void
export type CameraRenderer = (cam: CameraState, f: EffectFrame) => void
export type PostRenderer = (
  ctx: CanvasRenderingContext2D,
  f: EffectFrame,
  src: HTMLCanvasElement | null,
) => void

// ---------------------------------------------------------------- utilities

/** Deterministic PRNG so playback and export produce identical frames. */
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

export function hashString(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

const easeOut = (t: number) => 1 - Math.pow(1 - t, 3)
const easeIn = (t: number) => t * t * t
const clamp01 = (t: number) => Math.max(0, Math.min(1, t))
/** Rises to 1 at the midpoint and falls back to 0 — used for transitions. */
const arch = (t: number) => 1 - Math.abs(t * 2 - 1)

function rgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '')
  const full =
    h.length === 3
      ? h
          .split('')
          .map((c) => c + c)
          .join('')
      : h
  const n = parseInt(full, 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function rgba(hex: string, alpha: number): string {
  const [r, g, b] = rgb(hex)
  return `rgba(${r},${g},${b},${alpha})`
}

/** Soft radial falloff — the workhorse behind most glow-based presets. */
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

/** Resolves normalised 0..1 params to pixel coordinates plus a reference radius. */
function place(f: EffectFrame) {
  const cx = f.params.x * f.w
  const cy = f.params.y * f.h
  const unit = Math.min(f.w, f.h)
  return { cx, cy, unit }
}

// ---------------------------------------------------------------- overlays

const energyBeam: OverlayRenderer = (ctx, f) => {
  const { cx, cy, unit } = place(f)
  const p = f.progress
  const color = f.params.color
  const power = f.params.intensity
  const width = unit * 0.06 * (0.4 + f.params.size)

  ctx.save()
  ctx.globalCompositeOperation = 'lighter'

  // Charge: energy gathers at the origin before the beam fires.
  if (p < 0.24) {
    const c = p / 0.24
    const r = width * (0.6 + c * 1.8) * (1 + Math.sin(f.t * 40) * 0.06)
    glow(ctx, cx, cy, r * 2.4, color, 0.5 * power)
    glow(ctx, cx, cy, r, '#ffffff', 0.9 * power * c)
  } else {
    const bp = clamp01((p - 0.24) / 0.34)
    const fade = p > 0.76 ? 1 - (p - 0.76) / 0.24 : 1
    const reach = cx + (f.w - cx + unit * 0.1) * easeOut(bp)
    // Flicker keeps the beam alive instead of reading as a static bar.
    const flicker = 0.86 + Math.sin(f.t * 55) * 0.08 + Math.sin(f.t * 133) * 0.06
    const a = power * fade * flicker

    const layers: [number, string, number][] = [
      [width * 3.2, color, 0.18 * a],
      [width * 1.9, color, 0.34 * a],
      [width * 1.0, color, 0.7 * a],
      [width * 0.42, '#ffffff', 0.95 * a],
    ]
    for (const [w, c, alpha] of layers) {
      ctx.fillStyle = rgba(c, alpha)
      ctx.beginPath()
      ctx.roundRect(cx, cy - w / 2, reach - cx, w, w / 2)
      ctx.fill()
    }

    glow(ctx, cx, cy, width * 4.5, color, 0.5 * a)
    glow(ctx, cx, cy, width * 2, '#ffffff', 0.7 * a)

    // Impact bloom where the beam lands.
    if (bp > 0.35) {
      const ia = a * clamp01((bp - 0.35) / 0.3)
      glow(ctx, reach, cy, width * 5, color, 0.5 * ia)
      glow(ctx, reach, cy, width * 2.2, '#ffffff', 0.8 * ia)
    }
  }
  ctx.restore()
}

const impact: OverlayRenderer = (ctx, f) => {
  const { cx, cy, unit } = place(f)
  const p = f.progress
  const color = f.params.color
  const maxR = unit * 0.55 * (0.35 + f.params.size)
  const a = f.params.intensity

  ctx.save()
  ctx.globalCompositeOperation = 'lighter'

  // Two offset shockwave rings read as a much richer hit than one.
  for (const [delay, scale] of [
    [0, 1],
    [0.16, 0.66],
  ] as const) {
    const rp = clamp01((p - delay) / (1 - delay))
    if (rp <= 0) continue
    const r = maxR * scale * easeOut(rp)
    const alpha = (1 - rp) * a
    ctx.strokeStyle = rgba(color, alpha * 0.9)
    ctx.lineWidth = Math.max(1, unit * 0.02 * (1 - rp) * (0.5 + f.params.size))
    ctx.beginPath()
    ctx.arc(cx, cy, r, 0, Math.PI * 2)
    ctx.stroke()
  }

  // Central flash.
  if (p < 0.32) {
    const fp = 1 - p / 0.32
    glow(ctx, cx, cy, maxR * 0.7 * fp, '#ffffff', 0.95 * a * fp)
    glow(ctx, cx, cy, maxR * 1.1 * fp, color, 0.6 * a * fp)
  }

  // Radiating spikes.
  const r = rng(f.seed)
  const spikes = 11
  const spikeLen = maxR * (0.75 + r() * 0.4) * easeOut(p)
  const alpha = (1 - p) * a
  ctx.fillStyle = rgba(color, alpha * 0.85)
  for (let i = 0; i < spikes; i++) {
    const ang = (i / spikes) * Math.PI * 2 + f.seed * 0.001
    const len = spikeLen * (0.55 + rng(f.seed + i * 97)() * 0.8)
    const wid = unit * 0.018 * (1 - p)
    ctx.save()
    ctx.translate(cx, cy)
    ctx.rotate(ang)
    ctx.beginPath()
    ctx.moveTo(maxR * 0.15 * easeOut(p), -wid)
    ctx.lineTo(len, 0)
    ctx.lineTo(maxR * 0.15 * easeOut(p), wid)
    ctx.closePath()
    ctx.fill()
    ctx.restore()
  }
  ctx.restore()
}

const aura: OverlayRenderer = (ctx, f) => {
  const { cx, cy, unit } = place(f)
  const color = f.params.color
  const a = f.params.intensity
  const radius = unit * 0.3 * (0.4 + f.params.size * 1.4)
  // Fade in and out so the aura can sit under a long clip without popping.
  const env = Math.min(1, f.progress / 0.15) * Math.min(1, (1 - f.progress) / 0.15)
  const pulse = 1 + Math.sin(f.t * 5.5) * 0.07 + Math.sin(f.t * 11) * 0.03

  ctx.save()
  ctx.globalCompositeOperation = 'lighter'
  glow(ctx, cx, cy, radius * 1.6 * pulse, color, 0.32 * a * env)
  glow(ctx, cx, cy, radius * pulse, color, 0.42 * a * env)
  glow(ctx, cx, cy, radius * 0.42 * pulse, '#ffffff', 0.28 * a * env)

  // Ground ring anchors the aura to the surface the figure stands on.
  ctx.strokeStyle = rgba(color, 0.4 * a * env)
  ctx.lineWidth = unit * 0.008
  ctx.beginPath()
  ctx.ellipse(cx, cy + radius * 0.85, radius * 0.85, radius * 0.22, 0, 0, Math.PI * 2)
  ctx.stroke()

  // Rising wisps.
  const r = rng(f.seed)
  for (let i = 0; i < 22; i++) {
    const phase = (f.t * (0.5 + r() * 0.5) + r()) % 1
    const ang = r() * Math.PI * 2
    const spread = radius * (0.25 + r() * 0.75)
    const x = cx + Math.cos(ang) * spread * (1 - phase * 0.25)
    const y = cy + radius * 0.8 - phase * radius * 1.9
    const size = unit * 0.006 * (0.5 + r()) * (1 - phase)
    ctx.fillStyle = rgba(i % 4 === 0 ? '#ffffff' : color, (1 - phase) * 0.75 * a * env)
    ctx.beginPath()
    ctx.arc(x + Math.sin(phase * 7 + i) * unit * 0.012, y, Math.max(0.5, size), 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.restore()
}

const energyBall: OverlayRenderer = (ctx, f) => {
  const { cx, cy, unit } = place(f)
  const color = f.params.color
  const a = f.params.intensity
  const env = Math.min(1, f.progress / 0.18) * Math.min(1, (1 - f.progress) / 0.2)
  const r = unit * 0.14 * (0.4 + f.params.size * 1.6) * (1 + Math.sin(f.t * 9) * 0.05)

  ctx.save()
  ctx.globalCompositeOperation = 'lighter'
  glow(ctx, cx, cy, r * 3.2, color, 0.3 * a * env)
  glow(ctx, cx, cy, r * 1.5, color, 0.55 * a * env)
  glow(ctx, cx, cy, r * 0.7, '#ffffff', 0.95 * a * env)

  // Orbiting arcs give the sphere a sense of spin.
  ctx.lineWidth = Math.max(1, unit * 0.006)
  for (let i = 0; i < 3; i++) {
    const rot = f.t * (1.6 + i * 0.7) + i * 2.1
    ctx.save()
    ctx.translate(cx, cy)
    ctx.rotate(rot)
    ctx.strokeStyle = rgba(i === 1 ? '#ffffff' : color, 0.55 * a * env)
    ctx.beginPath()
    ctx.ellipse(0, 0, r * (1.5 + i * 0.32), r * (0.34 + i * 0.14), 0, 0, Math.PI * 2)
    ctx.stroke()
    ctx.restore()
  }
  ctx.restore()
}

const portal: OverlayRenderer = (ctx, f) => {
  const { cx, cy, unit } = place(f)
  const color = f.params.color
  const a = f.params.intensity
  // Opens fast, holds, closes fast.
  const open = Math.min(1, f.progress / 0.22)
  const close = Math.min(1, (1 - f.progress) / 0.22)
  const env = open * close
  const R = unit * 0.3 * (0.4 + f.params.size * 1.4) * env

  ctx.save()
  ctx.globalCompositeOperation = 'lighter'
  glow(ctx, cx, cy, R * 1.5, color, 0.35 * a)

  ctx.lineWidth = Math.max(1, unit * 0.01)
  for (let i = 0; i < 7; i++) {
    const t = i / 7
    const rot = f.t * (1.2 + t * 2.4) + t * Math.PI * 2
    const rr = R * (0.3 + t * 0.75)
    ctx.save()
    ctx.translate(cx, cy)
    ctx.rotate(rot)
    ctx.strokeStyle = rgba(i % 3 === 0 ? '#ffffff' : color, (0.25 + t * 0.4) * a)
    ctx.beginPath()
    ctx.ellipse(0, 0, rr, rr * 0.82, 0, 0.4, Math.PI * 1.5)
    ctx.stroke()
    ctx.restore()
  }

  ctx.globalCompositeOperation = 'source-over'
  const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, R * 0.72)
  core.addColorStop(0, `rgba(6,4,14,${0.9 * env})`)
  core.addColorStop(0.75, rgba(color, 0.28 * env))
  core.addColorStop(1, rgba(color, 0))
  ctx.fillStyle = core
  ctx.beginPath()
  ctx.ellipse(cx, cy, R * 0.72, R * 0.62, 0, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()
}

const slash: OverlayRenderer = (ctx, f) => {
  const { cx, cy, unit } = place(f)
  const color = f.params.color
  const a = f.params.intensity
  const len = unit * 0.9 * (0.4 + f.params.size)
  const p = f.progress
  // The blade sweeps out, then the trail fades.
  const sweep = easeOut(clamp01(p / 0.4))
  const fade = p > 0.45 ? 1 - (p - 0.45) / 0.55 : 1
  const angle = -0.55

  ctx.save()
  ctx.translate(cx, cy)
  ctx.rotate(angle)
  ctx.globalCompositeOperation = 'lighter'

  const segments = 26
  for (let i = 0; i < segments; i++) {
    const t0 = i / segments
    if (t0 > sweep) break
    const x = (t0 - 0.5) * len
    const y = Math.sin(t0 * Math.PI) * -unit * 0.16
    // Taper the stroke at both ends so it reads as a blade, not a tube.
    const taper = Math.sin(t0 * Math.PI)
    const w = unit * 0.03 * taper * (0.5 + f.params.size)
    ctx.fillStyle = rgba(color, 0.5 * a * fade * taper)
    ctx.beginPath()
    ctx.ellipse(x, y, len / segments, w, 0, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = rgba('#ffffff', 0.85 * a * fade * taper)
    ctx.beginPath()
    ctx.ellipse(x, y, len / segments, w * 0.35, 0, 0, Math.PI * 2)
    ctx.fill()
  }

  // Leading flare at the tip of the sweep.
  if (sweep < 1) {
    const x = (sweep - 0.5) * len
    const y = Math.sin(sweep * Math.PI) * -unit * 0.16
    glow(ctx, x, y, unit * 0.08, '#ffffff', 0.9 * a)
  }
  ctx.restore()
}

const speedLines: OverlayRenderer = (ctx, f) => {
  const cx = f.w / 2
  const cy = f.h / 2
  const a = f.params.intensity
  const env = Math.min(1, f.progress / 0.12) * Math.min(1, (1 - f.progress) / 0.25)
  const maxR = Math.hypot(f.w, f.h) / 2
  const inner = maxR * (0.28 + (1 - f.params.size) * 0.3)
  const r = rng(f.seed)

  ctx.save()
  ctx.globalCompositeOperation = 'lighter'
  const count = 90
  for (let i = 0; i < count; i++) {
    const ang = r() * Math.PI * 2
    const speed = 0.6 + r() * 1.8
    const phase = (f.t * speed + r() * 3) % 1
    const start = inner + phase * (maxR - inner) * 0.6
    const len = maxR * (0.12 + r() * 0.3)
    const w = 1 + r() * 2.5 * (0.4 + f.params.size)
    ctx.strokeStyle = rgba(f.params.color, (1 - phase) * 0.5 * a * env)
    ctx.lineWidth = w
    ctx.beginPath()
    ctx.moveTo(cx + Math.cos(ang) * start, cy + Math.sin(ang) * start)
    ctx.lineTo(cx + Math.cos(ang) * (start + len), cy + Math.sin(ang) * (start + len))
    ctx.stroke()
  }
  ctx.restore()
}

const explosion: OverlayRenderer = (ctx, f) => {
  const { cx, cy, unit } = place(f)
  const p = f.progress
  const a = f.params.intensity
  const maxR = unit * 0.45 * (0.4 + f.params.size * 1.3)
  const r = rng(f.seed)

  ctx.save()

  // Smoke first, so fire composites on top of it.
  if (p > 0.18) {
    const sp = (p - 0.18) / 0.82
    ctx.globalCompositeOperation = 'source-over'
    for (let i = 0; i < 14; i++) {
      const ang = r() * Math.PI * 2
      const dist = maxR * (0.2 + r() * 1.1) * easeOut(sp)
      const x = cx + Math.cos(ang) * dist
      const y = cy + Math.sin(ang) * dist - sp * maxR * 0.55
      const rad = maxR * (0.22 + r() * 0.35) * (0.5 + sp)
      const alpha = (1 - sp) * 0.32 * a
      const g = ctx.createRadialGradient(x, y, 0, x, y, rad)
      g.addColorStop(0, `rgba(72,66,64,${alpha})`)
      g.addColorStop(1, 'rgba(48,44,44,0)')
      ctx.fillStyle = g
      ctx.beginPath()
      ctx.arc(x, y, rad, 0, Math.PI * 2)
      ctx.fill()
    }
  }

  ctx.globalCompositeOperation = 'lighter'

  // Fireball.
  const fr = maxR * easeOut(Math.min(1, p / 0.45))
  const fade = p > 0.4 ? Math.max(0, 1 - (p - 0.4) / 0.45) : 1
  if (fade > 0) {
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, fr)
    g.addColorStop(0, `rgba(255,255,240,${0.95 * a * fade})`)
    g.addColorStop(0.28, rgba('#ffd34d', 0.8 * a * fade))
    g.addColorStop(0.6, rgba(f.params.color, 0.55 * a * fade))
    g.addColorStop(1, rgba(f.params.color, 0))
    ctx.fillStyle = g
    ctx.beginPath()
    ctx.arc(cx, cy, fr, 0, Math.PI * 2)
    ctx.fill()

    // Lobes break up the perfect circle.
    for (let i = 0; i < 7; i++) {
      const ang = r() * Math.PI * 2
      const d = fr * (0.35 + r() * 0.5)
      const rad = fr * (0.22 + r() * 0.3)
      glow(
        ctx,
        cx + Math.cos(ang) * d,
        cy + Math.sin(ang) * d,
        rad,
        i % 2 ? '#ffd34d' : f.params.color,
        0.45 * a * fade,
      )
    }
  }

  // Debris.
  if (p > 0.1) {
    const dp = (p - 0.1) / 0.9
    for (let i = 0; i < 26; i++) {
      const ang = r() * Math.PI * 2
      const speed = 0.6 + r() * 1.5
      const d = maxR * 1.5 * speed * easeOut(dp)
      const x = cx + Math.cos(ang) * d
      const y = cy + Math.sin(ang) * d + dp * dp * maxR * 1.2
      const size = unit * 0.006 * (0.5 + r())
      ctx.fillStyle = rgba('#ffcf7a', (1 - dp) * 0.9 * a)
      ctx.beginPath()
      ctx.arc(x, y, size, 0, Math.PI * 2)
      ctx.fill()
    }
  }
  ctx.restore()
}

const smoke: OverlayRenderer = (ctx, f) => {
  const { cx, cy, unit } = place(f)
  const a = f.params.intensity
  const env = Math.min(1, f.progress / 0.15) * Math.min(1, (1 - f.progress) / 0.35)
  const r = rng(f.seed)
  const base = unit * 0.2 * (0.4 + f.params.size)

  ctx.save()
  for (let i = 0; i < 18; i++) {
    const speed = 0.18 + r() * 0.22
    const phase = (f.t * speed + r()) % 1
    const drift = (r() - 0.5) * unit * 0.5
    const x = cx + drift * phase + Math.sin(phase * 4 + i) * unit * 0.03
    const y = cy - phase * unit * 0.55
    const rad = base * (0.4 + phase * 1.1)
    const alpha = Math.sin(phase * Math.PI) * 0.3 * a * env
    const g = ctx.createRadialGradient(x, y, 0, x, y, rad)
    g.addColorStop(0, rgba(f.params.color, alpha))
    g.addColorStop(1, rgba(f.params.color, 0))
    ctx.fillStyle = g
    ctx.beginPath()
    ctx.arc(x, y, rad, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.restore()
}

const sparks: OverlayRenderer = (ctx, f) => {
  const { cx, cy, unit } = place(f)
  const a = f.params.intensity
  const p = f.progress
  const r = rng(f.seed)
  const reach = unit * 0.5 * (0.4 + f.params.size)

  ctx.save()
  ctx.globalCompositeOperation = 'lighter'
  for (let i = 0; i < 46; i++) {
    const ang = r() * Math.PI * 2
    const speed = 0.4 + r() * 1.6
    const life = 0.5 + r() * 0.5
    const lp = clamp01(p / life)
    if (lp >= 1) continue
    const d = reach * speed * easeOut(lp)
    const gravity = lp * lp * reach * 0.9
    const x = cx + Math.cos(ang) * d
    const y = cy + Math.sin(ang) * d + gravity
    const alpha = (1 - lp) * a
    // Short trail pointing back toward the origin.
    ctx.strokeStyle = rgba(f.params.color, alpha * 0.65)
    ctx.lineWidth = Math.max(1, unit * 0.004)
    ctx.beginPath()
    ctx.moveTo(x, y)
    ctx.lineTo(x - Math.cos(ang) * unit * 0.03 * speed, y - Math.sin(ang) * unit * 0.03 * speed)
    ctx.stroke()
    ctx.fillStyle = rgba('#fffbe8', alpha)
    ctx.beginPath()
    ctx.arc(x, y, Math.max(0.6, unit * 0.0035 * (0.5 + r())), 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.restore()
}

const dust: OverlayRenderer = (ctx, f) => {
  const { cx, cy, unit } = place(f)
  const a = f.params.intensity
  const p = f.progress
  const r = rng(f.seed)
  const reach = unit * 0.6 * (0.4 + f.params.size)

  ctx.save()
  for (let i = 0; i < 22; i++) {
    const dir = r() < 0.5 ? -1 : 1
    const speed = 0.4 + r() * 1.2
    const lp = clamp01(p / (0.6 + r() * 0.4))
    const x = cx + dir * reach * speed * easeOut(lp)
    const y = cy - easeOut(lp) * unit * 0.12 * (0.4 + r())
    const rad = unit * 0.06 * (0.5 + r()) * (0.5 + lp * 1.4)
    const alpha = Math.sin(lp * Math.PI) * 0.34 * a
    const g = ctx.createRadialGradient(x, y, 0, x, y, rad)
    g.addColorStop(0, rgba(f.params.color, alpha))
    g.addColorStop(1, rgba(f.params.color, 0))
    ctx.fillStyle = g
    ctx.beginPath()
    ctx.ellipse(x, y, rad, rad * 0.62, 0, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.restore()
}

// ---------------------------------------------------------------- camera

const SHAKE_AMOUNT: Record<string, number> = { soft: 0.006, medium: 0.016, hard: 0.032 }

const cameraShake: CameraRenderer = (cam, f) => {
  const amount = SHAKE_AMOUNT[f.params.variant ?? 'medium'] ?? SHAKE_AMOUNT.medium
  // Energy decays over the clip, the way a real impact settles.
  const decay = Math.pow(1 - f.progress, 2)
  const amp = amount * f.w * decay
  const t = f.t
  cam.x += (Math.sin(t * 47) + Math.sin(t * 83.3) * 0.6) * amp
  cam.y += (Math.cos(t * 53.7) + Math.sin(t * 97.1) * 0.6) * amp * 0.8
  cam.rotation += Math.sin(t * 61) * amount * 0.5 * decay
  // Shake pushes in slightly so the frame edges never expose the background.
  cam.scale *= 1 + amount * 1.5 * decay
}

const punchZoom: CameraRenderer = (cam, f) => {
  const strength = 0.06 + f.params.intensity * 0.26
  // Snap in, then ease back out.
  const p = f.progress
  const curve = p < 0.22 ? easeOut(p / 0.22) : 1 - easeIn((p - 0.22) / 0.78)
  cam.scale *= 1 + strength * curve
}

const motionBlurCam: CameraRenderer = (cam, f) => {
  cam.blur += f.params.intensity * 9 * Math.sin(Math.min(1, f.progress * 3) * Math.PI * 0.5)
}

const handheld: CameraRenderer = (cam, f) => {
  const amp = f.params.intensity * f.w * 0.008
  const t = f.t
  cam.x += (Math.sin(t * 1.7) + Math.sin(t * 2.9) * 0.5) * amp
  cam.y += (Math.cos(t * 1.3) + Math.sin(t * 2.3) * 0.5) * amp * 0.7
  cam.rotation += Math.sin(t * 0.9) * f.params.intensity * 0.004
  cam.scale *= 1.02
}

const transZoom: CameraRenderer = (cam, f) => {
  cam.scale *= 1 + f.params.intensity * 0.5 * arch(f.progress)
}

// ---------------------------------------------------------------- post

/** Reusable scratch canvases — allocating one per frame would thrash the GC. */
const scratchPool: HTMLCanvasElement[] = []

function scratch(index: number, w: number, h: number): HTMLCanvasElement {
  let c = scratchPool[index]
  if (!c) {
    c = document.createElement('canvas')
    scratchPool[index] = c
  }
  if (c.width !== w || c.height !== h) {
    c.width = w
    c.height = h
  }
  return c
}

const flashPost: PostRenderer = (ctx, f) => {
  // Sharp attack, quick decay — a flash that lingers looks like a fade.
  const a = f.params.intensity * Math.pow(1 - f.progress, 2.2)
  ctx.save()
  ctx.fillStyle = rgba(f.params.color, a)
  ctx.fillRect(0, 0, f.w, f.h)
  ctx.restore()
}

const glitchPost: PostRenderer = (ctx, f, src) => {
  if (!src) return
  const amount = f.params.intensity
  // Re-seeding per displayed frame keeps the noise jumpy but reproducible.
  const frameSeed = f.seed + Math.floor(f.t * 24) * 7919
  const r = rng(frameSeed)
  const slices = Math.round(4 + amount * 16)

  ctx.save()
  for (let i = 0; i < slices; i++) {
    const y = r() * f.h
    const h = (4 + r() * 40) * (0.4 + amount)
    const dx = (r() - 0.5) * f.w * 0.14 * amount
    ctx.drawImage(src, 0, y, f.w, h, dx, y, f.w, h)
  }
  // Occasional colour bars.
  ctx.globalCompositeOperation = 'lighter'
  for (let i = 0; i < Math.round(amount * 4); i++) {
    const y = r() * f.h
    const h = 2 + r() * 10
    ctx.fillStyle = `rgba(${r() > 0.5 ? '255,40,90' : '40,220,255'},${0.14 + r() * 0.22})`
    ctx.fillRect(0, y, f.w, h)
  }
  ctx.restore()
}

/** Isolates one RGB channel of `src` into a scratch canvas via multiply. */
function channel(src: HTMLCanvasElement, mask: string, slot: number): HTMLCanvasElement {
  const c = scratch(slot, src.width, src.height)
  const g = c.getContext('2d')!
  g.globalCompositeOperation = 'source-over'
  g.clearRect(0, 0, c.width, c.height)
  g.drawImage(src, 0, 0)
  g.globalCompositeOperation = 'multiply'
  g.fillStyle = mask
  g.fillRect(0, 0, c.width, c.height)
  g.globalCompositeOperation = 'source-over'
  return c
}

const rgbSplitPost: PostRenderer = (ctx, f, src) => {
  if (!src) return
  const offset = f.params.intensity * f.w * 0.012 * (0.6 + Math.sin(f.t * 8) * 0.4)
  const red = channel(src, '#ff0000', 1)
  const cyan = channel(src, '#00ffff', 2)

  ctx.save()
  ctx.fillStyle = '#000000'
  ctx.fillRect(0, 0, f.w, f.h)
  ctx.globalCompositeOperation = 'lighter'
  ctx.drawImage(red, -offset, 0)
  ctx.drawImage(cyan, offset, 0)
  ctx.restore()
}

const glowPost: PostRenderer = (ctx, f, src) => {
  if (!src) return
  const a = f.params.intensity * 0.55
  ctx.save()
  ctx.globalCompositeOperation = 'lighter'
  ctx.globalAlpha = a
  ctx.filter = `blur(${Math.round(6 + f.params.intensity * 14)}px)`
  ctx.drawImage(src, 0, 0)
  ctx.filter = 'none'
  ctx.restore()
}

const bloomPost: PostRenderer = (ctx, f, src) => {
  if (!src) return
  // Brightness + contrast crushes the mid-tones so only highlights bloom.
  ctx.save()
  ctx.globalCompositeOperation = 'lighter'
  ctx.globalAlpha = 0.35 + f.params.intensity * 0.45
  ctx.filter = `blur(${Math.round(10 + f.params.intensity * 22)}px) brightness(1.6) contrast(1.7)`
  ctx.drawImage(src, 0, 0)
  ctx.filter = 'none'
  ctx.restore()
}

const pixelatePost: PostRenderer = (ctx, f, src) => {
  if (!src) return
  const factor = Math.max(2, Math.round(2 + f.params.intensity * 60))
  const sw = Math.max(2, Math.floor(f.w / factor))
  const sh = Math.max(2, Math.floor(f.h / factor))
  const small = scratch(3, sw, sh)
  const g = small.getContext('2d')!
  g.clearRect(0, 0, sw, sh)
  g.drawImage(src, 0, 0, sw, sh)

  ctx.save()
  ctx.imageSmoothingEnabled = false
  ctx.clearRect(0, 0, f.w, f.h)
  ctx.drawImage(small, 0, 0, sw, sh, 0, 0, f.w, f.h)
  ctx.restore()
}

const vignettePost: PostRenderer = (ctx, f) => {
  const a = f.params.intensity
  const g = ctx.createRadialGradient(
    f.w / 2,
    f.h / 2,
    Math.min(f.w, f.h) * 0.28,
    f.w / 2,
    f.h / 2,
    Math.hypot(f.w, f.h) * 0.58,
  )
  g.addColorStop(0, 'rgba(0,0,0,0)')
  g.addColorStop(1, `rgba(0,0,0,${0.85 * a})`)
  ctx.save()
  ctx.fillStyle = g
  ctx.fillRect(0, 0, f.w, f.h)
  ctx.restore()
}

const blurPost: PostRenderer = (ctx, f, src) => {
  if (!src) return
  const radius = 1 + f.params.intensity * 22
  ctx.save()
  ctx.clearRect(0, 0, f.w, f.h)
  ctx.filter = `blur(${radius.toFixed(1)}px)`
  ctx.drawImage(src, 0, 0)
  ctx.filter = 'none'
  ctx.restore()
}

const transFade: PostRenderer = (ctx, f) => {
  ctx.save()
  ctx.fillStyle = rgba(f.params.color, arch(f.progress) * f.params.intensity)
  ctx.fillRect(0, 0, f.w, f.h)
  ctx.restore()
}

const transFlash: PostRenderer = (ctx, f) => {
  const a = Math.pow(arch(f.progress), 0.55) * f.params.intensity
  ctx.save()
  ctx.fillStyle = rgba(f.params.color, a)
  ctx.fillRect(0, 0, f.w, f.h)
  ctx.restore()
}

const transSwipe: PostRenderer = (ctx, f) => {
  const p = f.progress
  ctx.save()
  ctx.fillStyle = rgba(f.params.color, 1)
  if (p < 0.5) {
    // Cover from the left.
    ctx.fillRect(0, 0, f.w * easeOut(p / 0.5), f.h)
  } else {
    // Uncover to the right.
    const x = f.w * easeIn((p - 0.5) / 0.5)
    ctx.fillRect(x, 0, f.w - x, f.h)
  }
  ctx.restore()
}

const transBlur: PostRenderer = (ctx, f, src) => {
  if (!src) return
  const radius = arch(f.progress) * f.params.intensity * 26
  if (radius < 0.5) return
  ctx.save()
  ctx.clearRect(0, 0, f.w, f.h)
  ctx.filter = `blur(${radius.toFixed(1)}px)`
  ctx.drawImage(src, 0, 0)
  ctx.filter = 'none'
  ctx.restore()
}

const transDissolve: PostRenderer = (ctx, f) => {
  // Ordered-ish noise dither: cheap, and it reads as a grain dissolve.
  const a = arch(f.progress) * f.params.intensity
  if (a <= 0.01) return
  const cell = 8
  const cols = Math.ceil(f.w / cell)
  const rows = Math.ceil(f.h / cell)
  const r = rng(f.seed + Math.floor(f.t * 18) * 131)
  ctx.save()
  ctx.fillStyle = rgba(f.params.color, 1)
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      if (r() < a) ctx.fillRect(x * cell, y * cell, cell, cell)
    }
  }
  ctx.restore()
}

const transGlitch: PostRenderer = (ctx, f, src) => {
  glitchPost(ctx, { ...f, params: { ...f.params, intensity: arch(f.progress) } }, src)
  const a = Math.pow(arch(f.progress), 3) * 0.7
  ctx.save()
  ctx.fillStyle = `rgba(255,255,255,${a})`
  ctx.fillRect(0, 0, f.w, f.h)
  ctx.restore()
}

// ---------------------------------------------------------------- registries

export const OVERLAY_RENDERERS: Record<string, OverlayRenderer> = {
  'energy-beam': energyBeam,
  impact,
  aura,
  'energy-ball': energyBall,
  portal,
  slash,
  'speed-lines': speedLines,
  explosion,
  smoke,
  sparks,
  dust,
}

export const CAMERA_RENDERERS: Record<string, CameraRenderer> = {
  'camera-shake': cameraShake,
  'punch-zoom': punchZoom,
  'motion-blur': motionBlurCam,
  handheld,
  'trans-zoom': transZoom,
}

export const POST_RENDERERS: Record<string, PostRenderer> = {
  flash: flashPost,
  glitch: glitchPost,
  'rgb-split': rgbSplitPost,
  glow: glowPost,
  bloom: bloomPost,
  pixelate: pixelatePost,
  vignette: vignettePost,
  blur: blurPost,
  'trans-fade': transFade,
  'trans-flash': transFlash,
  'trans-swipe': transSwipe,
  'trans-blur': transBlur,
  'trans-dissolve': transDissolve,
  'trans-glitch': transGlitch,
}

/** Post effects that need a copy of the frame beneath them. */
export const POST_NEEDS_SOURCE = new Set([
  'glitch',
  'rgb-split',
  'glow',
  'bloom',
  'pixelate',
  'blur',
  'trans-blur',
  'trans-glitch',
  ...EXTRA_POST_NEEDS_SOURCE,
])

// The twenty new effects live in renderersExtra.ts; merge their registries so the
// compositor keeps a single lookup per layer.
Object.assign(OVERLAY_RENDERERS, EXTRA_OVERLAY_RENDERERS)
Object.assign(POST_RENDERERS, EXTRA_POST_RENDERERS)
