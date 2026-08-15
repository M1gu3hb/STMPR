import { Camera, Grid3x3, Layers, Timer } from 'lucide-react'
import { useStore } from '../state/store.ts'
import { SectionTitle } from '../ui/primitives'

const FEATURES = [
  { icon: Layers, title: 'Onion skin', body: 'Superpone los últimos frames para clavar cada movimiento.' },
  { icon: Grid3x3, title: 'Cuadrícula y centro', body: 'Encuadre estable entre foto y foto.' },
  { icon: Timer, title: 'Cuenta regresiva e intervalómetro', body: 'Dispara sin tocar el equipo, o automáticamente cada N segundos.' },
]

export function CapturePanel() {
  const setCaptureOpen = useStore((s) => s.setCaptureOpen)
  const secure = window.isSecureContext
  const supported = Boolean(navigator.mediaDevices?.getUserMedia)

  return (
    <div className="flex h-full flex-col">
      <SectionTitle>Cámara</SectionTitle>

      <div className="px-4">
        <button
          type="button"
          disabled={!secure || !supported}
          onClick={() => setCaptureOpen(true)}
          className="flex w-full flex-col items-center gap-2 rounded-xl bg-gradient-to-br from-accent to-accent-2 px-4 py-6 text-white shadow-[0_4px_20px_-6px_rgba(99,102,241,0.9)] transition hover:brightness-110 disabled:opacity-40"
        >
          <Camera size={24} />
          <span className="text-sm font-semibold">Abrir estudio de captura</span>
          <span className="text-[11px] opacity-80">Anima directamente con tu cámara</span>
        </button>

        {!supported && (
          <p className="mt-2 rounded-lg bg-amber-500/10 px-3 py-2 text-[11px] leading-relaxed text-amber-300">
            Este navegador no expone la API de cámara (getUserMedia).
          </p>
        )}
        {supported && !secure && (
          <p className="mt-2 rounded-lg bg-amber-500/10 px-3 py-2 text-[11px] leading-relaxed text-amber-300">
            La cámara solo funciona en HTTPS o localhost. Abre la aplicación desde una URL segura.
          </p>
        )}
      </div>

      <div className="mt-4 flex flex-col gap-2 px-4">
        {FEATURES.map(({ icon: Icon, title, body }) => (
          <div key={title} className="flex items-start gap-2.5 rounded-xl border border-line-soft bg-panel-2 p-3">
            <span className="mt-px flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-accent/15 text-accent-soft">
              <Icon size={13} />
            </span>
            <div>
              <p className="text-xs font-medium text-ink">{title}</p>
              <p className="mt-0.5 text-[10.5px] leading-relaxed text-ink-faint">{body}</p>
            </div>
          </div>
        ))}
      </div>

      <p className="mt-auto px-4 pb-4 text-[10.5px] leading-relaxed text-ink-faint">
        Las fotos se guardan en tu navegador y nunca salen de tu equipo. Los frames capturados
        aparecen en la tira inferior, listos para reordenar y ajustar holds.
      </p>
    </div>
  )
}
