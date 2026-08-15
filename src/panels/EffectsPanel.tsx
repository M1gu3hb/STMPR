import { useState } from 'react'
import { Sparkles } from 'lucide-react'
import { EFFECTS, EFFECT_CATEGORIES, type EffectDef } from '../effects/catalog.ts'
import { SCENE_PRESETS } from '../presets/scenePresets.ts'
import { setDragPayload } from '../state/dragPayload.ts'
import { addPayload } from '../state/actions.ts'
import { SectionTitle, Segmented } from '../ui/primitives'
import { transport } from '../state/transport.ts'

type Tab = 'effects' | 'transitions' | 'presets'

function EffectCard({ effect }: { effect: EffectDef }) {
  return (
    <button
      type="button"
      draggable
      onDragStart={(e) => setDragPayload(e, { type: 'effect', effectId: effect.id })}
      onClick={() => addPayload({ type: 'effect', effectId: effect.id })}
      title={`${effect.description} — clic para añadir en el playhead, o arrastra a la línea de tiempo`}
      className="group flex cursor-grab flex-col items-center gap-1.5 rounded-lg border border-line-soft bg-panel-2 px-2 py-3 transition hover:-translate-y-0.5 hover:border-accent/60 hover:bg-panel-3 active:cursor-grabbing"
    >
      <span className="text-xl leading-none transition group-hover:scale-110">{effect.icon}</span>
      <span className="text-center text-[10.5px] font-medium leading-tight text-ink-dim group-hover:text-ink">
        {effect.name}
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
