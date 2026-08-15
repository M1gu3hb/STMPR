import type { TextProps } from '../state/types.ts'

export interface TextPreset {
  id: string
  label: string
  description: string
  /** Preview styling for the card in the sidebar. */
  preview: string
  build: (content: string) => TextProps
}

const FALLBACK = `ui-sans-serif, system-ui, 'Segoe UI', Roboto, Arial, sans-serif`

export const TEXT_FONTS = [
  { id: `Inter, ${FALLBACK}`, label: 'Inter (Sans)' },
  { id: `Georgia, 'Times New Roman', serif`, label: 'Georgia (Serif)' },
  { id: `'Impact', 'Haettenschweiler', sans-serif`, label: 'Impact' },
  { id: `'Courier New', ui-monospace, monospace`, label: 'Courier' },
  { id: `'Trebuchet MS', ${FALLBACK}`, label: 'Trebuchet' },
]

export const TEXT_PRESETS: TextPreset[] = [
  {
    id: 'title',
    label: 'Título',
    description: 'Grande y centrado, para abrir la película.',
    preview: 'font-black tracking-tight text-2xl',
    build: (content) => ({
      content,
      preset: 'title',
      font: `Inter, ${FALLBACK}`,
      size: 96,
      color: '#ffffff',
      strokeColor: '#000000',
      strokeWidth: 0,
      align: 'center',
      x: 0.5,
      y: 0.42,
    }),
  },
  {
    id: 'subtitle',
    label: 'Subtítulo',
    description: 'Texto de apoyo bajo el título.',
    preview: 'font-medium tracking-wide text-base text-ink-dim',
    build: (content) => ({
      content,
      preset: 'subtitle',
      font: `Inter, ${FALLBACK}`,
      size: 42,
      color: '#d6d6e6',
      strokeColor: '#000000',
      strokeWidth: 0,
      align: 'center',
      x: 0.5,
      y: 0.58,
    }),
  },
  {
    id: 'comic',
    label: 'Comic',
    description: 'Onomatopeya con contorno grueso.',
    preview: 'font-black italic text-2xl',
    build: (content) => ({
      content,
      preset: 'comic',
      font: `'Impact', 'Haettenschweiler', sans-serif`,
      size: 132,
      color: '#ffd63d',
      strokeColor: '#12080a',
      strokeWidth: 14,
      align: 'center',
      x: 0.5,
      y: 0.4,
    }),
  },
  {
    id: 'impact',
    label: 'Impact',
    description: 'Mayúsculas condensadas, alto contraste.',
    preview: 'font-black uppercase text-xl tracking-tighter',
    build: (content) => ({
      content: content.toUpperCase(),
      preset: 'impact',
      font: `'Impact', 'Haettenschweiler', sans-serif`,
      size: 110,
      color: '#ffffff',
      strokeColor: '#000000',
      strokeWidth: 8,
      align: 'center',
      x: 0.5,
      y: 0.5,
    }),
  },
  {
    id: 'cinematic',
    label: 'Cinematic',
    description: 'Espaciado amplio, estilo cartel de cine.',
    preview: 'font-light uppercase text-lg tracking-[0.35em]',
    build: (content) => ({
      content: content.toUpperCase(),
      preset: 'cinematic',
      font: `Georgia, 'Times New Roman', serif`,
      size: 58,
      color: '#f2f2f7',
      strokeColor: '#000000',
      strokeWidth: 0,
      align: 'center',
      x: 0.5,
      y: 0.82,
    }),
  },
]

export const TEXT_PRESETS_BY_ID: Record<string, TextPreset> = Object.fromEntries(
  TEXT_PRESETS.map((p) => [p.id, p]),
)

/** Letter-spacing per preset, in ems — applied manually since canvas has no tracking. */
export function trackingFor(preset: string): number {
  if (preset === 'cinematic') return 0.35
  if (preset === 'impact') return -0.02
  return 0
}

/**
 * Draws text on the canvas honouring the preset's tracking, stroke and alignment.
 * Canvas has no letter-spacing in every engine we target, so wide tracking is
 * rendered glyph by glyph.
 */
export function drawText(
  ctx: CanvasRenderingContext2D,
  text: TextProps,
  w: number,
  h: number,
  alpha: number,
) {
  const size = text.size
  ctx.save()
  ctx.globalAlpha = alpha
  ctx.font = `${text.preset === 'subtitle' ? '500' : '800'} ${size}px ${text.font}`
  ctx.textBaseline = 'middle'
  ctx.lineJoin = 'round'
  ctx.miterLimit = 2

  const tracking = trackingFor(text.preset) * size
  const x = text.x * w
  const y = text.y * h
  const lines = text.content.split('\n')
  const lineHeight = size * 1.15
  const startY = y - ((lines.length - 1) * lineHeight) / 2

  // A soft shadow keeps light text legible over a bright frame.
  ctx.shadowColor = 'rgba(0,0,0,0.55)'
  ctx.shadowBlur = size * 0.12
  ctx.shadowOffsetY = size * 0.03

  lines.forEach((line, li) => {
    const ly = startY + li * lineHeight
    if (tracking === 0) {
      ctx.textAlign = text.align
      if (text.strokeWidth > 0) {
        ctx.strokeStyle = text.strokeColor
        ctx.lineWidth = text.strokeWidth
        ctx.strokeText(line, x, ly)
      }
      ctx.fillStyle = text.color
      ctx.fillText(line, x, ly)
      return
    }

    // Manual tracking: measure the tracked width, then lay out glyph by glyph.
    const chars = [...line]
    const total =
      chars.reduce((sum, ch) => sum + ctx.measureText(ch).width, 0) + tracking * (chars.length - 1)
    let cursor = text.align === 'center' ? x - total / 2 : text.align === 'right' ? x - total : x
    ctx.textAlign = 'left'
    for (const ch of chars) {
      if (text.strokeWidth > 0) {
        ctx.strokeStyle = text.strokeColor
        ctx.lineWidth = text.strokeWidth
        ctx.strokeText(ch, cursor, ly)
      }
      ctx.fillStyle = text.color
      ctx.fillText(ch, cursor, ly)
      cursor += ctx.measureText(ch).width + tracking
    }
  })

  ctx.restore()
}
