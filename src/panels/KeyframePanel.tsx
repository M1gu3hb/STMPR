/**
 * Keyframe editing UI, shared by every inspector section.
 *
 * `KeyDiamond` sits next to a property control: one click records (or updates) a
 * keyframe with the property's current value at the playhead. `KeyframeList`
 * shows every keyframe of the clip with time, value, easing and delete — the
 * "show keyframes in the inspector" half of the spec, kept honest and editable.
 */

import { Diamond, Trash2 } from 'lucide-react'
import { useStore } from '../state/store.ts'
import { transport, useTime } from '../state/transport.ts'
import type { Clip } from '../state/types.ts'
import {
  removeKeyframeAt,
  upsertKeyframe,
  type Easing,
  type KeyframeProp,
} from '../state/keyframes.ts'

const EASINGS: { value: Easing; label: string }[] = [
  { value: 'linear', label: 'Lineal' },
  { value: 'easeIn', label: 'Ease in' },
  { value: 'easeOut', label: 'Ease out' },
  { value: 'easeInOut', label: 'Ease in-out' },
  { value: 'hold', label: 'Hold' },
]

export const PROP_LABELS: Record<KeyframeProp, string> = {
  x: 'Posición X',
  y: 'Posición Y',
  scale: 'Escala',
  rotation: 'Rotación',
  opacity: 'Opacidad',
  volume: 'Volumen',
  pan: 'Pan',
  intensity: 'Intensidad',
  size: 'Tamaño',
}

/** Clip-local playhead time, clamped into the clip. */
export function localPlayhead(clip: Clip): number {
  return Math.max(0, Math.min(clip.duration, transport.getTime() - clip.start))
}

export function KeyDiamond({
  clip,
  prop,
  currentValue,
}: {
  clip: Clip
  prop: KeyframeProp
  currentValue: number
}) {
  const updateClip = useStore((s) => s.updateClip)
  const pushHistory = useStore((s) => s.pushHistory)
  const time = useTime()
  const local = Math.max(0, Math.min(clip.duration, time - clip.start))
  const kfs = clip.keyframes?.[prop]
  const hasHere = (kfs ?? []).some((k) => Math.abs(k.t - local) <= 1 / 240)

  return (
    <button
      type="button"
      title={
        hasHere
          ? `Quitar el keyframe de ${PROP_LABELS[prop]} en el playhead`
          : `Añadir keyframe de ${PROP_LABELS[prop]} en el playhead`
      }
      data-testid={`kf-${prop}`}
      onClick={() => {
        pushHistory()
        const next = hasHere
          ? removeKeyframeAt(kfs ?? [], local)
          : upsertKeyframe(kfs, local, currentValue)
        updateClip(clip.id, {
          keyframes: { ...clip.keyframes, [prop]: next.length > 0 ? next : undefined },
        })
      }}
      className={[
        'rounded p-0.5 transition hover:bg-white/10',
        hasHere ? 'text-amber-300' : (kfs?.length ?? 0) > 0 ? 'text-accent-soft' : 'text-ink-faint',
      ].join(' ')}
    >
      <Diamond size={11} fill={hasHere ? 'currentColor' : 'none'} />
    </button>
  )
}

/** Editable list of every keyframe on the clip. */
export function KeyframeList({ clip }: { clip: Clip }) {
  const updateClip = useStore((s) => s.updateClip)
  const pushHistory = useStore((s) => s.pushHistory)
  const map = clip.keyframes
  if (!map) return null

  const entries = (Object.keys(map) as KeyframeProp[]).filter((p) => (map[p]?.length ?? 0) > 0)
  if (entries.length === 0) return null

  return (
    <div className="border-b border-line-soft px-4 py-3">
      <h4 className="mb-2 text-[10px] font-semibold uppercase tracking-[0.14em] text-ink-faint">
        Keyframes
      </h4>
      <div className="flex flex-col gap-2">
        {entries.map((prop) => (
          <div key={prop}>
            <p className="mb-1 text-[10.5px] font-medium text-ink-dim">{PROP_LABELS[prop]}</p>
            <div className="flex flex-col gap-1">
              {(map[prop] ?? []).map((kf) => (
                <div
                  key={`${prop}-${kf.t.toFixed(4)}`}
                  className="flex items-center gap-1.5 rounded bg-panel-2 px-1.5 py-1"
                >
                  <button
                    type="button"
                    onClick={() => transport.setTime(clip.start + kf.t)}
                    title="Ir a este keyframe"
                    className="font-mono text-[10px] text-accent-soft hover:underline"
                  >
                    {kf.t.toFixed(2)}s
                  </button>
                  <span className="font-mono text-[10px] text-ink-dim">
                    {Math.abs(kf.v) >= 100 ? kf.v.toFixed(0) : kf.v.toFixed(2)}
                  </span>
                  <select
                    value={kf.e}
                    onChange={(e) => {
                      pushHistory()
                      const next = (map[prop] ?? []).map((k) =>
                        Math.abs(k.t - kf.t) <= 1e-6 ? { ...k, e: e.target.value as Easing } : k,
                      )
                      updateClip(clip.id, { keyframes: { ...map, [prop]: next } })
                    }}
                    className="ml-auto rounded border border-line bg-panel-3 px-1 py-0.5 text-[9.5px] text-ink-dim outline-none"
                  >
                    {EASINGS.map((e) => (
                      <option key={e.value} value={e.value}>
                        {e.label}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    title="Eliminar keyframe"
                    onClick={() => {
                      pushHistory()
                      const next = removeKeyframeAt(map[prop] ?? [], kf.t)
                      updateClip(clip.id, {
                        keyframes: { ...map, [prop]: next.length > 0 ? next : undefined },
                      })
                    }}
                    className="rounded p-0.5 text-ink-faint transition hover:text-red-300"
                  >
                    <Trash2 size={10} />
                  </button>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
