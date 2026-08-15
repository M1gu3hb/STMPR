import { useState } from 'react'
import { X } from 'lucide-react'
import { markOnboardingSeen } from '../persistence/settings.ts'

const STEPS = [
  { n: 1, title: 'Importa tus fotografías.', body: 'Selecciona todas las fotos de tu escena de una vez.' },
  { n: 2, title: 'Elige tus FPS.', body: '12 FPS es el punto de partida clásico del stop motion.' },
  { n: 3, title: 'Añade efectos y sonido.', body: 'Arrástralos a la línea de tiempo, o usa un preset.' },
  { n: 4, title: 'Exporta tu película.', body: 'Elige resolución y descarga el vídeo.' },
]

export function Onboarding({ onClose }: { onClose: () => void }) {
  const [closing, setClosing] = useState(false)

  const close = () => {
    setClosing(true)
    markOnboardingSeen()
    // Let the fade finish before unmounting.
    setTimeout(onClose, 140)
  }

  return (
    <div
      className={[
        'fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-sm transition-opacity',
        closing ? 'opacity-0' : 'opacity-100',
      ].join(' ')}
      onClick={close}
    >
      <div
        className="animate-fade-in relative w-full max-w-lg overflow-hidden rounded-2xl border border-line bg-panel shadow-[0_30px_90px_-20px_rgba(0,0,0,0.95)]"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={close}
          aria-label="Cerrar"
          className="absolute right-3 top-3 rounded-lg p-1.5 text-ink-faint transition hover:bg-white/5 hover:text-ink"
        >
          <X size={16} />
        </button>

        <div className="border-b border-line-soft bg-gradient-to-br from-accent/12 to-accent-2/8 px-6 py-5">
          <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-accent-soft">
            StopMotion Studio
          </p>
          <h2 className="mt-1.5 text-xl font-semibold tracking-tight text-ink">
            Crea escenas. Añade efectos. Da vida a tus figuras.
          </h2>
          <p className="mt-1.5 text-[13px] leading-relaxed text-ink-dim">
            Ya hay un proyecto de ejemplo cargado. Pulsa play para verlo, o empieza con tus propias
            fotos.
          </p>
        </div>

        <ol className="grid grid-cols-1 gap-1 px-6 py-5 sm:grid-cols-2">
          {STEPS.map((step) => (
            <li key={step.n} className="flex items-start gap-3 rounded-lg p-2">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-accent/15 text-sm font-semibold text-accent-soft">
                {step.n}
              </span>
              <div className="min-w-0">
                <p className="text-[13px] font-medium text-ink">{step.title}</p>
                <p className="mt-0.5 text-[11.5px] leading-relaxed text-ink-faint">{step.body}</p>
              </div>
            </li>
          ))}
        </ol>

        <div className="flex items-center justify-between gap-3 border-t border-line-soft px-6 py-4">
          <p className="text-[11px] text-ink-faint">
            Atajos: <span className="font-mono text-ink-dim">Espacio</span> reproduce ·{' '}
            <span className="font-mono text-ink-dim">← →</span> avanza frame a frame
          </p>
          <button
            type="button"
            onClick={close}
            className="rounded-lg bg-gradient-to-r from-accent to-accent-2 px-5 py-2 text-sm font-semibold text-white shadow-[0_3px_16px_-4px_rgba(99,102,241,0.9)] transition hover:brightness-110"
          >
            Empezar
          </button>
        </div>
      </div>
    </div>
  )
}
