import { useEffect, useRef, useState } from 'react'
import { Sparkles } from 'lucide-react'
import { EFFECTS, EFFECT_CATEGORIES, type EffectDef } from '../effects/catalog.ts'
import {
  CAMERA_RENDERERS,
  OVERLAY_RENDERERS,
  POST_NEEDS_SOURCE,
  POST_RENDERERS,
  hashString,
  type CameraState,
} from '../effects/renderers.ts'
import { SCENE_PRESETS } from '../presets/scenePresets.ts'
import { setDragPayload } from '../state/dragPayload.ts'
import { addPayload } from '../state/actions.ts'
import { SectionTitle, Segmented } from '../ui/primitives'
import { transport } from '../state/transport.ts'

type Tab = 'effects' | 'transitions' | 'presets'

/**
 * Live thumbnail: the effect's *real* renderer drawn on a tiny canvas — a static
 * mid-animation frame at rest, and a looping animated preview on hover. It runs
 * the exact code the compositor runs, so what the card shows is what you get.
 */
function EffectThumb({ effect, animate }: { effect: EffectDef; animate: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const w = (canvas.width = 128)
    const h = (canvas.height = 72)
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const seed = hashString(effect.id)
    let raf = 0
    const started = performance.now()

    const drawAt = (progress: number, t: number) => {
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.globalAlpha = 1
      ctx.globalCompositeOperation = 'source-over'
      // A dark checker stand-in for footage, so posts have pixels to distort.
      ctx.fillStyle = '#191926'
      ctx.fillRect(0, 0, w, h)
      ctx.fillStyle = '#242438'
      for (let y = 0; y < 3; y++) {
        for (let x = 0; x < 5; x++) {
          if ((x + y) % 2 === 0) ctx.fillRect((x * w) / 5, (y * h) / 3, w / 5, h / 3)
        }
      }
      const frame = {
        params: { ...effect.defaults },
        progress,
        t,
        w,
        h,
        seed,
      }
      if (effect.layer === 'overlay') {
        OVERLAY_RENDERERS[effect.id]?.(ctx, frame)
      } else if (effect.layer === 'post') {
        let src: HTMLCanvasElement | null = null
        if (POST_NEEDS_SOURCE.has(effect.id)) {
          src = document.createElement('canvas')
          src.width = w
          src.height = h
          src.getContext('2d')!.drawImage(canvas, 0, 0)
        }
        POST_RENDERERS[effect.id]?.(ctx, frame, src)
      } else {
        // Camera effects have no pixels of their own: visualise the displacement.
        const cam: CameraState = { x: 0, y: 0, scale: 1, rotation: 0, blur: 0 }
        CAMERA_RENDERERS[effect.id]?.(cam, frame)
        ctx.save()
        ctx.translate(w / 2 + cam.x * 0.35, h / 2 + cam.y * 0.35)
        ctx.rotate(cam.rotation)
        ctx.scale(cam.scale, cam.scale)
        ctx.strokeStyle = 'rgba(255,255,255,0.75)'
        ctx.lineWidth = 2
        ctx.strokeRect(-w * 0.32, -h * 0.32, w * 0.64, h * 0.64)
        ctx.restore()
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.globalAlpha = 1
      ctx.globalCompositeOperation = 'source-over'
    }

    if (!animate) {
      drawAt(0.45, effect.defaultDuration * 0.45)
      return
    }
    const loop = () => {
      const elapsed = ((performance.now() - started) / 1000) % effect.defaultDuration
      drawAt(elapsed / effect.defaultDuration, elapsed)
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [effect, animate])

  return <canvas ref={ref} className="h-[44px] w-full rounded-md object-cover" />
}

function EffectCard({ effect }: { effect: EffectDef }) {
  const [hover, setHover] = useState(false)
  return (
    <button
      type="button"
      draggable
      onDragStart={(e) => setDragPayload(e, { type: 'effect', effectId: effect.id })}
      onClick={() => addPayload({ type: 'effect', effectId: effect.id })}
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
      title={`${effect.description} — clic para añadir en el playhead, o arrastra a la línea de tiempo`}
      className="group flex cursor-grab flex-col items-stretch gap-1.5 rounded-lg border border-line-soft bg-panel-2 px-1.5 py-1.5 transition hover:-translate-y-0.5 hover:border-accent/60 hover:bg-panel-3 active:cursor-grabbing"
    >
      <EffectThumb effect={effect} animate={hover} />
      <span className="text-center text-[10px] font-medium leading-tight text-ink-dim group-hover:text-ink">
        {effect.icon} {effect.name}
      </span>
    </button>
  )
}

export function EffectsPanel() {
  const [tab, setTab] = useState<Tab>('effects')

  return (
    <div className="flex h-full flex-col">
      <SectionTitle>Efectos</SectionTitle>

      <div className="px-4 pb-3">
        <Segmented
          size="sm"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'effects', label: 'Efectos' },
            { value: 'transitions', label: 'Transiciones' },
            { value: 'presets', label: 'Presets' },
          ]}
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-5">
        {tab === 'effects' &&
          EFFECT_CATEGORIES.map((category) => (
            <div key={category.id} className="mb-4">
              <h4 className="mb-2 text-[10px] font-semibold uppercase tracking-[0.14em] text-ink-faint">
                {category.label}
              </h4>
              <div className="grid grid-cols-3 gap-2">
                {EFFECTS.filter((e) => e.category === category.id).map((effect) => (
                  <EffectCard key={effect.id} effect={effect} />
                ))}
              </div>
            </div>
          ))}

        {tab === 'transitions' && (
          <>
            <p className="mb-3 text-[11px] leading-relaxed text-ink-faint">
              Colócalas entre dos escenas. Se aplican sobre toda la imagen.
            </p>
            <div className="grid grid-cols-3 gap-2">
              {EFFECTS.filter((e) => e.category === 'transition').map((effect) => (
                <EffectCard key={effect.id} effect={effect} />
              ))}
            </div>
          </>
        )}

        {tab === 'presets' && (
          <>
            <p className="mb-3 text-[11px] leading-relaxed text-ink-faint">
              Un clic añade varios efectos y sonidos ya sincronizados entre sí, en la posición del
              playhead.
            </p>
            <div className="flex flex-col gap-2">
              {SCENE_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  draggable
                  onDragStart={(e) => setDragPayload(e, { type: 'preset', presetId: preset.id })}
                  onClick={() => addPayload({ type: 'preset', presetId: preset.id })}
                  title={`Añadir en ${transport.getTime().toFixed(1)}s`}
                  className="group cursor-grab rounded-xl border border-line-soft bg-panel-2 p-3 text-left transition hover:-translate-y-0.5 hover:border-accent/60 hover:bg-panel-3 active:cursor-grabbing"
                >
                  <div className="flex items-center gap-2">
                    <span className="text-lg leading-none">{preset.icon}</span>
                    <span className="flex-1 text-sm font-semibold text-ink">{preset.name}</span>
                    <Sparkles
                      size={13}
                      className="text-ink-faint transition group-hover:text-accent-soft"
                    />
                  </div>
                  <p className="mt-1.5 text-[11px] leading-relaxed text-ink-faint">
                    {preset.description}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-1">
                    {preset.tags.map((tag) => (
                      <span
                        key={tag}
                        className="rounded bg-panel-3 px-1.5 py-0.5 text-[9.5px] text-ink-faint"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
