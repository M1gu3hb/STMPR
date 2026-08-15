import { useEffect, useRef } from 'react'
import { Music, Sparkles, Type, Video } from 'lucide-react'
import type { Clip, MediaAsset } from '../state/types.ts'
import { peaksForClip } from '../audio/engine.ts'
import { getEffect } from '../effects/catalog.ts'
import { useThumbnail } from '../media/thumbnails.ts'

const KIND_STYLES: Record<string, string> = {
  sequence: 'from-indigo-500/85 to-indigo-700/85 border-indigo-400/50',
  image: 'from-indigo-500/85 to-indigo-700/85 border-indigo-400/50',
  video: 'from-sky-500/85 to-sky-700/85 border-sky-400/50',
  effect: 'from-fuchsia-500/80 to-violet-700/80 border-fuchsia-400/50',
  text: 'from-amber-500/80 to-orange-600/80 border-amber-400/50',
  audio: 'from-emerald-500/80 to-teal-700/80 border-emerald-400/50',
}

/** Draws the clip's waveform from real audio peaks. */
function Waveform({ clip, width, height }: { clip: Clip; width: number; height: number }) {
  const ref = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const w = Math.max(1, Math.floor(width))
    const h = Math.max(1, Math.floor(height))
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    canvas.width = w * dpr
    canvas.height = h * dpr
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.scale(dpr, dpr)
    ctx.clearRect(0, 0, w, h)

    const peaks = peaksForClip(clip)
    if (!peaks || peaks.length === 0) return

    ctx.fillStyle = 'rgba(255,255,255,0.55)'
    const mid = h / 2
    const bars = Math.min(w, 400)
    const barWidth = w / bars
    for (let i = 0; i < bars; i++) {
      const peak = peaks[Math.floor((i / bars) * peaks.length)] ?? 0
      const barHeight = Math.max(1, peak * (h * 0.82))
      ctx.fillRect(i * barWidth, mid - barHeight / 2, Math.max(0.7, barWidth * 0.72), barHeight)
    }
  }, [clip, width, height])

  return <canvas ref={ref} style={{ width, height }} className="pointer-events-none block" />
}

export function TimelineClip({
  clip,
  asset,
  left,
  width,
  height,
  selected,
  onPointerDown,
  onTrimPointerDown,
}: {
  clip: Clip
  asset?: MediaAsset
  left: number
  width: number
  height: number
  selected: boolean
  onPointerDown: (event: React.PointerEvent) => void
  onTrimPointerDown: (event: React.PointerEvent, edge: 'left' | 'right') => void
}) {
  const style = KIND_STYLES[clip.kind] ?? KIND_STYLES.sequence
  const effect = getEffect(clip.effectId)
  const tooNarrow = width < 46
  const thumbnail = useThumbnail(asset?.id)

  return (
    <div
      onPointerDown={onPointerDown}
      title={clip.name}
      className={[
        'absolute top-1 cursor-grab overflow-hidden rounded-md border bg-gradient-to-b active:cursor-grabbing',
        style,
        selected ? 'z-10 ring-2 ring-white/90' : 'hover:brightness-115',
      ].join(' ')}
      style={{ left, width: Math.max(8, width), height: height - 8 }}
    >
      {/* Sequence and video clips get a filmstrip of their own thumbnail. */}
      {(clip.kind === 'sequence' || clip.kind === 'image' || clip.kind === 'video') &&
        thumbnail && (
          <div
            className="absolute inset-0 opacity-55"
            style={{
              backgroundImage: `url(${thumbnail})`,
              backgroundSize: 'auto 100%',
              backgroundRepeat: 'repeat-x',
            }}
          />
        )}

      {clip.kind === 'audio' && (
        <div className="absolute inset-0 flex items-center opacity-80">
          <Waveform clip={clip} width={Math.max(8, width)} height={height - 8} />
        </div>
      )}

      <div className="absolute inset-x-0 top-0 flex items-center gap-1 bg-black/35 px-1.5 py-[3px] backdrop-blur-[1px]">
        {clip.kind === 'audio' && <Music size={10} className="shrink-0 text-white/85" />}
        {clip.kind === 'effect' && <Sparkles size={10} className="shrink-0 text-white/85" />}
        {clip.kind === 'text' && <Type size={10} className="shrink-0 text-white/85" />}
        {(clip.kind === 'sequence' || clip.kind === 'video' || clip.kind === 'image') && (
          <Video size={10} className="shrink-0 text-white/85" />
        )}
        {!tooNarrow && (
          <span className="truncate text-[10px] font-medium text-white/95">
            {effect?.icon ? `${effect.icon} ` : ''}
            {clip.name}
          </span>
        )}
      </div>

      {/* Frame count badge makes the stop-motion nature of a clip legible at a glance. */}
      {clip.kind === 'sequence' && width > 96 && (
        <span className="absolute bottom-1 right-1.5 rounded bg-black/55 px-1 py-px font-mono text-[9px] text-white/85">
          {asset?.frames?.length ?? asset?.frameCount ?? '—'}f · {clip.fps}fps
        </span>
      )}

      {/* Trim handles — visible on hover/selection, wide enough to actually grab. */}
      {width > 26 && (
        <>
          <div
            onPointerDown={(e) => onTrimPointerDown(e, 'left')}
            title="Recortar inicio"
            className={[
              'absolute inset-y-0 left-0 w-2 cursor-ew-resize',
              selected ? 'bg-white/25' : 'opacity-0 hover:opacity-100 hover:bg-white/20',
            ].join(' ')}
          />
          <div
            onPointerDown={(e) => onTrimPointerDown(e, 'right')}
            title="Recortar final"
            className={[
              'absolute inset-y-0 right-0 w-2 cursor-ew-resize',
              selected ? 'bg-white/25' : 'opacity-0 hover:opacity-100 hover:bg-white/20',
            ].join(' ')}
          />
        </>
      )}
    </div>
  )
}
