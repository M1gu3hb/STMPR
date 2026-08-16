import { useState } from 'react'
import { Play, Plus } from 'lucide-react'
import { SOUND_CATEGORIES, SOUND_LIBRARY } from '../audio/library.ts'
import { previewSound } from '../audio/engine.ts'
import { setDragPayload } from '../state/dragPayload.ts'
import { addPayload } from '../state/actions.ts'
import { SectionTitle, Segmented } from '../ui/primitives'
import { VoiceRecorder } from './VoiceRecorder'
import { MusicGeneratorPanel } from './MusicGeneratorPanel'
import { MixerPanel } from './MixerPanel'

type SoundTab = 'library' | 'voice' | 'music' | 'mix'

export function SoundsPanel() {
  const [tab, setTab] = useState<SoundTab>('library')

  return (
    <div className="flex h-full flex-col">
      <SectionTitle>Sonido</SectionTitle>

      <div className="px-4 pb-3">
        <Segmented
          size="sm"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'library', label: 'Sonidos' },
            { value: 'voice', label: 'Voz' },
            { value: 'music', label: 'Música' },
            { value: 'mix', label: 'Mezcla' },
          ]}
        />
      </div>

      {tab === 'voice' && (
        <div className="min-h-0 flex-1 overflow-y-auto pb-5">
          <VoiceRecorder />
        </div>
      )}
      {tab === 'music' && (
        <div className="min-h-0 flex-1 overflow-y-auto pb-5">
          <MusicGeneratorPanel />
        </div>
      )}
      {tab === 'mix' && (
        <div className="min-h-0 flex-1 overflow-y-auto pb-5">
          <MixerPanel />
        </div>
      )}

      {tab === 'library' && (
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-5">
        {SOUND_CATEGORIES.map((category) => {
          const sounds = SOUND_LIBRARY.filter((s) => s.category === category)
          if (sounds.length === 0) return null
          return (
            <div key={category} className="mb-4">
              <h4 className="mb-2 text-[10px] font-semibold uppercase tracking-[0.14em] text-ink-faint">
                {category}
              </h4>
              <div className="flex flex-col gap-1.5">
                {sounds.map((sound) => (
                  <div
                    key={sound.id}
                    draggable
                    onDragStart={(e) => setDragPayload(e, { type: 'sound', soundId: sound.id })}
                    className="group flex cursor-grab items-center gap-2 rounded-lg border border-line-soft bg-panel-2 px-2 py-1.5 transition hover:border-accent/50 hover:bg-panel-3 active:cursor-grabbing"
                  >
                    <button
                      type="button"
                      onClick={() => previewSound(sound.id)}
                      title="Escuchar"
                      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-panel-3 text-ink-dim transition group-hover:bg-accent group-hover:text-white"
                    >
                      <Play size={11} fill="currentColor" className="ml-px" />
                    </button>

                    <span className="min-w-0 flex-1 truncate text-[11.5px] text-ink-dim group-hover:text-ink">
                      {sound.name}
                    </span>
                    <span className="shrink-0 font-mono text-[9.5px] text-ink-faint">
                      {sound.duration.toFixed(1)}s
                    </span>

                    <button
                      type="button"
                      onClick={() => addPayload({ type: 'sound', soundId: sound.id })}
                      title="Añadir en el playhead"
                      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-ink-faint transition hover:bg-accent hover:text-white"
                    >
                      <Plus size={13} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )
        })}
      </div>
      )}
    </div>
  )
}
