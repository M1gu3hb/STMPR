import { useState } from 'react'
import { Crosshair, Eraser, MousePointerClick, Pipette, Sparkles, Wand2 } from 'lucide-react'
import { useStore } from '../state/store.ts'
import { transport } from '../state/transport.ts'
import { assetRegistry } from '../media/assetRegistry.ts'
import { CHROMA_SWATCHES, DEFAULT_CHROMA } from '../ai-tools/chromaKey.ts'
import { chromaFromDetection, detectBackgroundColor } from '../ai-tools/backgroundRemoval.ts'
import { resolveClipStill } from '../player/compositor.ts'
import { makeSequenceClip } from '../state/factories.ts'
import { DEMO_GREEN_ID } from '../demo/demoProject.ts'
import { beginEyedropper } from '../player/eyedropper.ts'
import { Badge, ColorField, SectionTitle, Slider, Toggle } from '../ui/primitives'

/** The clip the AI tools operate on — the selection, if it holds pixels. */
function useTargetClip() {
  const project = useStore((s) => s.project)
  const selectedClipId = useStore((s) => s.selectedClipId)
  const clip = project.clips.find((c) => c.id === selectedClipId)
  if (!clip) return undefined
  if (clip.kind !== 'sequence' && clip.kind !== 'image' && clip.kind !== 'video') return undefined
  return clip
}

function ChromaKeySection() {
  const clip = useTargetClip()
  const updateClip = useStore((s) => s.updateClip)
  const pushHistory = useStore((s) => s.pushHistory)
  const addClip = useStore((s) => s.addClip)
  const selectClip = useStore((s) => s.selectClip)
  const showToast = useStore((s) => s.showToast)
  const fps = useStore((s) => s.project.fps)

  const chroma = clip?.chroma ?? DEFAULT_CHROMA

  const patch = (next: Partial<typeof chroma>) => {
    if (!clip) return
    updateClip(clip.id, { chroma: { ...chroma, ...next } })
  }

  /** Drops the built-in green-screen footage in so the tool has something to key. */
  const loadGreenScreenDemo = () => {
    const clipToAdd = makeSequenceClip({
      assetId: DEMO_GREEN_ID,
      trackId: 'v2',
      start: transport.getTime(),
      fps,
      ticks: assetRegistry.providerFrameCount(DEMO_GREEN_ID),
      name: 'Figura — Pantalla verde',
    })
    clipToAdd.chroma = { ...DEFAULT_CHROMA, enabled: true }
    clipToAdd.transform = { x: -180, y: 40, scale: 0.62, rotation: 0, opacity: 1 }
    addClip(clipToAdd)
    selectClip(clipToAdd.id)
    showToast('Clip de pantalla verde añadido con chroma key activado')
  }

  if (!clip) {
    return (
      <div className="mx-4 rounded-xl border border-line-soft bg-panel-2 p-3">
        <p className="text-[11px] leading-relaxed text-ink-faint">
          Selecciona un clip de imagen o vídeo en la línea de tiempo para activar el chroma key.
        </p>
        <button
          type="button"
          onClick={loadGreenScreenDemo}
          className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-lg bg-accent/15 px-3 py-2 text-xs font-semibold text-accent-soft transition hover:bg-accent/25"
        >
          <Sparkles size={13} /> Probar con la figura en pantalla verde
        </button>
      </div>
    )
  }

  return (
    <div className="mx-4 flex flex-col gap-3 rounded-xl border border-line-soft bg-panel-2 p-3">
      <Toggle
        checked={chroma.enabled}
        onChange={(enabled) => {
          pushHistory()
          patch({ enabled })
        }}
        label={chroma.enabled ? 'Chroma key activado' : 'Chroma key desactivado'}
      />

      <div className={chroma.enabled ? 'flex flex-col gap-3' : 'pointer-events-none flex flex-col gap-3 opacity-40'}>
        <div className="flex items-end gap-2">
          <div className="min-w-0 flex-1">
            <ColorField
              label="Color a eliminar"
              value={chroma.color}
              onChange={(color) => patch({ color })}
              swatches={CHROMA_SWATCHES.map((s) => s.color)}
            />
          </div>
          <button
            type="button"
            onClick={() => {
              pushHistory()
              beginEyedropper((color) => patch({ color }))
              showToast('Haz clic sobre el color a eliminar en la vista previa.')
            }}
            title="Cuentagotas: elige el color haciendo clic en la vista previa"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-panel-3 text-ink-dim transition hover:bg-accent hover:text-white"
          >
            <Pipette size={13} />
          </button>
        </div>
        <Slider
          label="Tolerancia"
          min={0}
          max={1}
          value={chroma.tolerance}
          onCommit={pushHistory}
          onChange={(tolerance) => patch({ tolerance })}
          format={(v) => `${Math.round(v * 100)}%`}
        />
        <Slider
          label="Suavizado"
          min={0}
          max={1}
          value={chroma.softness}
          onCommit={pushHistory}
          onChange={(softness) => patch({ softness })}
          format={(v) => `${Math.round(v * 100)}%`}
        />
        <Slider
          label="Intensidad"
          min={0}
          max={1}
          value={chroma.strength}
          onCommit={pushHistory}
          onChange={(strength) => patch({ strength })}
          format={(v) => `${Math.round(v * 100)}%`}
        />
      </div>

      <p className="text-[10.5px] leading-relaxed text-ink-faint">
        Se aplica en tiempo real sobre el clip <span className="text-ink-dim">{clip.name}</span>.
      </p>
    </div>
  )
}

function RemoveBackgroundSection() {
  const clip = useTargetClip()
  const updateClip = useStore((s) => s.updateClip)
  const pushHistory = useStore((s) => s.pushHistory)
  const showToast = useStore((s) => s.showToast)
  const [busy, setBusy] = useState(false)

  const run = () => {
    if (!clip) {
      showToast('Selecciona primero un clip de imagen o vídeo.')
      return
    }
    setBusy(true)
    try {
      const local = transport.getTime() - clip.start
      // Unified media resolution: works for sequences, stills AND video frames.
      const frame = resolveClipStill(useStore.getState().project, clip, Math.max(0, local))
      if (!frame) {
        showToast('No se pudo leer el frame actual. Coloca el playhead sobre el clip.')
        return
      }

      const detected = detectBackgroundColor(frame)
      if (!detected) {
        showToast('No se pudo analizar el fondo de este clip.')
        return
      }

      pushHistory()
      updateClip(clip.id, {
        chroma: chromaFromDetection(detected, clip.chroma ?? DEFAULT_CHROMA),
      })
      showToast(
        detected.confidence > 0.55
          ? `Fondo detectado (${detected.color}) y eliminado. Ajusta la tolerancia si hace falta.`
          : `Fondo poco uniforme: se aplicó ${detected.color}, pero necesitarás ajustar la tolerancia.`,
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mx-4 rounded-xl border border-line-soft bg-panel-2 p-3">
      <div className="mb-2 flex items-center gap-2">
        <span className="text-xs font-semibold text-ink">Quitar fondo</span>
        <Badge>Automático</Badge>
      </div>

      <button
        type="button"
        disabled={busy}
        onClick={run}
        className="flex w-full items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-accent to-accent-2 px-3 py-2.5 text-xs font-semibold text-white shadow-[0_3px_16px_-4px_rgba(99,102,241,0.9)] transition hover:brightness-110 disabled:opacity-60"
      >
        <Eraser size={14} /> Eliminar fondo
      </button>

      <p className="mt-2 text-[10.5px] leading-relaxed text-ink-faint">
        Detecta el color dominante del borde del frame y lo elimina. Funciona de verdad con fondos
        planos: pantalla verde, cartulina, pared lisa.
      </p>
      <p className="mt-1.5 text-[10.5px] leading-relaxed text-ink-faint">
        Para fondos con textura hará falta segmentación por IA (rembg / SAM). La interfaz ya está
        preparada; el modelo se conecta después porque no puede ejecutarse en un despliegue
        estático.
      </p>
    </div>
  )
}

const TRACKING_STEPS = [
  { icon: MousePointerClick, label: 'Selecciona el personaje', body: 'Elige el clip en la línea de tiempo.' },
  { icon: Crosshair, label: 'Marca el objeto', body: 'Encuadra lo que quieres seguir.' },
  { icon: Wand2, label: 'Seguir durante el clip', body: 'El efecto queda pegado al movimiento.' },
]

function TrackingSection() {
  const clip = useTargetClip()
  const showToast = useStore((s) => s.showToast)

  return (
    <div className="mx-4 rounded-xl border border-line-soft bg-panel-2 p-3">
      <div className="mb-2.5 flex items-center gap-2">
        <span className="text-xs font-semibold text-ink">Seguir objeto</span>
        <Badge tone="warn">Prototipo</Badge>
      </div>

      <ol className="flex flex-col gap-2">
        {TRACKING_STEPS.map((step, index) => {
          const Icon = step.icon
          const done = index === 0 && Boolean(clip)
          return (
            <li key={step.label} className="flex items-start gap-2.5">
              <span
                className={[
                  'mt-px flex h-6 w-6 shrink-0 items-center justify-center rounded-lg',
                  done ? 'bg-accent text-white' : 'bg-panel-3 text-ink-faint',
                ].join(' ')}
              >
                <Icon size={12} />
              </span>
              <div className="min-w-0">
                <p className="text-[11.5px] font-medium text-ink-dim">
                  {index + 1}. {step.label}
                </p>
                <p className="text-[10.5px] leading-relaxed text-ink-faint">{step.body}</p>
              </div>
            </li>
          )
        })}
      </ol>

      <button
        type="button"
        onClick={() =>
          showToast(
            'El seguimiento de objetos está planificado para la siguiente fase. Hoy los efectos se posicionan a mano desde el inspector.',
          )
        }
        className="mt-3 w-full rounded-lg border border-line px-3 py-2 text-xs font-medium text-ink-dim transition hover:border-accent/50 hover:text-ink"
      >
        Ver estado de la función
      </button>
    </div>
  )
}

export function AiPanel() {
  return (
    <div className="flex h-full flex-col overflow-y-auto pb-5">
      <SectionTitle>Pantalla verde</SectionTitle>
      <ChromaKeySection />

      <SectionTitle>IA</SectionTitle>
      <RemoveBackgroundSection />

      <div className="h-3" />
      <TrackingSection />
    </div>
  )
}
