import { useState } from 'react'
import { Type } from 'lucide-react'
import { TEXT_PRESETS } from '../text/presets.ts'
import { setDragPayload } from '../state/dragPayload.ts'
import { addPayload } from '../state/actions.ts'
import { SectionTitle } from '../ui/primitives'

export function TextPanel() {
  const [content, setContent] = useState('BATALLA FINAL')

  const text = content.trim() || 'Tu texto'

  return (
    <div className="flex h-full flex-col">
      <SectionTitle>Texto</SectionTitle>

      <div className="px-4 pb-3">
        <label className="mb-1.5 block text-xs text-ink-dim">Contenido</label>
        <textarea
          value={content}
          onChange={(e) => setContent(e.target.value)}
          rows={2}
          placeholder="Escribe tu texto…"
          className="w-full resize-none rounded-lg border border-line bg-panel-2 px-2.5 py-2 text-sm text-ink outline-none transition placeholder:text-ink-faint focus:border-accent"
        />
        <p className="mt-1 text-[10.5px] text-ink-faint">
          Usa Enter para partir el texto en dos líneas.
        </p>
      </div>

      <SectionTitle>Presets</SectionTitle>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-5">
        <div className="flex flex-col gap-2">
          {TEXT_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              draggable
              onDragStart={(e) =>
                setDragPayload(e, { type: 'text', presetId: preset.id, content: text })
              }
              onClick={() => addPayload({ type: 'text', presetId: preset.id, content: text })}
              className="group cursor-grab overflow-hidden rounded-xl border border-line-soft bg-panel-2 text-left transition hover:-translate-y-0.5 hover:border-accent/60 active:cursor-grabbing"
            >
              {/* Live preview of the styling on a mock frame. */}
              <div className="flex h-16 items-center justify-center bg-gradient-to-br from-[#1a1a26] to-[#0e0e16] px-3">
                <span
                  className={`truncate text-white ${preset.preview}`}
                  style={
                    preset.id === 'comic'
                      ? { color: '#ffd63d', WebkitTextStroke: '1.5px #12080a' }
                      : undefined
                  }
                >
                  {text.split('\n')[0]}
                </span>
              </div>
              <div className="flex items-center gap-2 px-3 py-2">
                <Type size={12} className="text-ink-faint group-hover:text-accent-soft" />
                <span className="text-xs font-semibold text-ink">{preset.label}</span>
                <span className="ml-auto truncate text-[10px] text-ink-faint">
                  {preset.description}
                </span>
              </div>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
