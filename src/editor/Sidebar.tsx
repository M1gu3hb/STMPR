import { Camera, Image, Music, Sparkles, Type, Wand2 } from 'lucide-react'
import { useStore } from '../state/store.ts'
import type { SidebarSection } from '../state/types.ts'
import { MediaPanel } from '../panels/MediaPanel'
import { CapturePanel } from '../panels/CapturePanel'
import { EffectsPanel } from '../panels/EffectsPanel'
import { SoundsPanel } from '../panels/SoundsPanel'
import { TextPanel } from '../panels/TextPanel'
import { AiPanel } from '../panels/AiPanel'

const SECTIONS: { id: SidebarSection; label: string; icon: typeof Image }[] = [
  { id: 'media', label: 'Media', icon: Image },
  { id: 'capture', label: 'Cámara', icon: Camera },
  { id: 'effects', label: 'Efectos', icon: Sparkles },
  { id: 'sounds', label: 'Sonidos', icon: Music },
  { id: 'text', label: 'Texto', icon: Type },
  // Labelled for what it does. There is no model here: chroma key plus
  // dominant-border-colour detection.
  { id: 'ai', label: 'Fondo', icon: Wand2 },
]

export function Sidebar() {
  const section = useStore((s) => s.section)
  const setSection = useStore((s) => s.setSection)

  return (
    <div className="flex h-full shrink-0">
      {/* Icon rail */}
      <nav className="flex w-[64px] shrink-0 flex-col gap-1 border-r border-line bg-panel-2 py-2">
        {SECTIONS.map(({ id, label, icon: Icon }) => {
          const active = section === id
          return (
            <button
              key={id}
              type="button"
              onClick={() => setSection(id)}
              className={[
                'relative mx-1.5 flex flex-col items-center gap-1 rounded-lg py-2.5 transition',
                active ? 'bg-accent/12 text-accent-soft' : 'text-ink-faint hover:bg-white/5 hover:text-ink-dim',
              ].join(' ')}
            >
              {active && (
                <span className="absolute left-0 top-1/2 h-6 w-[2.5px] -translate-y-1/2 rounded-r-full bg-accent" />
              )}
              <Icon size={18} />
              <span className="text-[10px] font-medium">{label}</span>
            </button>
          )
        })}
      </nav>

      {/* Panel content */}
      <div className="hidden w-[300px] shrink-0 border-r border-line bg-panel md:block">
        {section === 'media' && <MediaPanel />}
        {section === 'capture' && <CapturePanel />}
        {section === 'effects' && <EffectsPanel />}
        {section === 'sounds' && <SoundsPanel />}
        {section === 'text' && <TextPanel />}
        {section === 'ai' && <AiPanel />}
      </div>
    </div>
  )
}
