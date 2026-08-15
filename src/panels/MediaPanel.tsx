import { useRef, useState } from 'react'
import { FileVideo, Images, Loader2, Music4, Plus, Trash2 } from 'lucide-react'
import { useStore } from '../state/store'
import { assetRegistry } from '../media/assetRegistry'
import { importFiles } from '../media/importer'
import { setDragPayload } from '../state/dragPayload'
import { addPayload, appendAssetToTimeline } from '../state/actions'
import { Badge, SectionTitle } from '../ui/primitives'

const FPS_OPTIONS = [6, 8, 12, 15, 24]

/**
 * The stop-motion control: frame rate is the single most important setting in this
 * kind of project, so it gets its own always-visible panel rather than being buried
 * in project settings. Changing it retimes every sequence on the timeline.
 */
function StopMotionPanel() {
  const project = useStore((s) => s.project)
  const setProjectFps = useStore((s) => s.setProjectFps)

  const frames = project.clips
    .filter((c) => c.kind === 'sequence')
    .reduce((sum, c) => sum + assetRegistry.frameCount(c.assetId), 0)
  const seconds = frames / project.fps

  return (
    <div className="mx-4 mb-1 rounded-xl border border-line-soft bg-panel-2 p-3">
      <div className="mb-2.5 flex items-center gap-2">
        <span className="text-xs font-semibold text-ink">Stop Motion</span>
        <Badge tone="accent">FPS</Badge>
      </div>

      <div className="grid grid-cols-5 gap-1">
        {FPS_OPTIONS.map((fps) => {
          const active = project.fps === fps
          return (
            <button
              key={fps}
              type="button"
              onClick={() => setProjectFps(fps)}
              className={[
                'rounded-lg py-2 text-center transition',
                active
                  ? 'bg-gradient-to-b from-accent to-accent-2 text-white shadow-[0_2px_12px_-2px_rgba(99,102,241,0.85)]'
                  : 'bg-panel-3/70 text-ink-dim hover:bg-panel-3 hover:text-ink',
              ].join(' ')}
            >
              <span className="block text-sm font-semibold leading-none">{fps}</span>
              <span className="mt-0.5 block text-[9px] uppercase tracking-wide opacity-70">fps</span>
            </button>
          )
        })}
      </div>

      <p className="mt-2.5 font-mono text-[11px] text-ink-dim">
        {frames} frames · {project.fps} FPS ·{' '}
        <span className="text-ink">{seconds.toFixed(1)} segundos</span>
      </p>
      <p className="mt-1 text-[10.5px] leading-relaxed text-ink-faint">
        Menos FPS = movimiento más marcado, el look clásico del stop motion. Más FPS = más suave.
      </p>
    </div>
  )
}

export function MediaPanel() {
  const assets = useStore((s) => s.assets)
  const addAssets = useStore((s) => s.addAssets)
  const removeAsset = useStore((s) => s.removeAsset)
  const selectedAssetIds = useStore((s) => s.selectedAssetIds)
  const toggleAssetSelection = useStore((s) => s.toggleAssetSelection)
  const showToast = useStore((s) => s.showToast)
  const fps = useStore((s) => s.project.fps)

  const [busy, setBusy] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const imageInput = useRef<HTMLInputElement>(null)
  const videoInput = useRef<HTMLInputElement>(null)
  const audioInput = useRef<HTMLInputElement>(null)

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return
    setBusy(true)
    try {
      const imported = await importFiles(Array.from(files), fps)
      if (imported.length === 0) {
        showToast('No se pudo leer ningún archivo compatible.')
        return
      }
      addAssets(imported)
      const frames = imported.reduce((sum, a) => sum + (a.kind === 'sequence' ? a.frameCount : 0), 0)
      showToast(
        frames > 0
          ? `${frames} frames importados · arrástralos a la línea de tiempo`
          : `${imported.length} archivo(s) importado(s)`,
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="flex h-full flex-col"
      onDragOver={(e) => {
        // Only react to real files, not internal clip drags.
        if (!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        setDragOver(true)
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        setDragOver(false)
        void handleFiles(e.dataTransfer.files)
      }}
    >
      <SectionTitle>Media</SectionTitle>

      <div className="px-4 pb-3">
        <button
          type="button"
          disabled={busy}
          onClick={() => imageInput.current?.click()}
          className={[
            'flex w-full flex-col items-center gap-1.5 rounded-xl border-2 border-dashed px-4 py-6 transition',
            dragOver
              ? 'border-accent bg-accent/10'
              : 'border-line hover:border-accent/60 hover:bg-accent/5',
          ].join(' ')}
        >
          {busy ? (
            <Loader2 size={22} className="animate-spin text-accent-soft" />
          ) : (
            <Images size={22} className="text-accent-soft" />
          )}
          <span className="text-sm font-semibold text-ink">+ Importar frames</span>
          <span className="text-[11px] text-ink-faint">
            Selecciona varias fotos · se ordenan solas
          </span>
        </button>

        <div className="mt-2 grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => videoInput.current?.click()}
            className="flex items-center justify-center gap-1.5 rounded-lg bg-panel-3/70 px-2 py-2 text-[11px] font-medium text-ink-dim transition hover:bg-panel-3 hover:text-ink"
          >
            <FileVideo size={13} /> + Video
          </button>
          <button
            type="button"
            onClick={() => audioInput.current?.click()}
            className="flex items-center justify-center gap-1.5 rounded-lg bg-panel-3/70 px-2 py-2 text-[11px] font-medium text-ink-dim transition hover:bg-panel-3 hover:text-ink"
          >
            <Music4 size={13} /> + Audio
          </button>
        </div>

        <input
          ref={imageInput}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            void handleFiles(e.target.files)
            e.target.value = ''
          }}
        />
        <input
          ref={videoInput}
          type="file"
          accept="video/*"
          hidden
          onChange={(e) => {
            void handleFiles(e.target.files)
            e.target.value = ''
          }}
        />
        <input
          ref={audioInput}
          type="file"
          accept="audio/*"
          hidden
          onChange={(e) => {
            void handleFiles(e.target.files)
            e.target.value = ''
          }}
        />
      </div>

      <StopMotionPanel />

      <SectionTitle
        action={
          selectedAssetIds.length > 0 ? (
            <button
              type="button"
              onClick={() => addPayload({ type: 'assets', assetIds: selectedAssetIds })}
              className="rounded-md bg-accent/15 px-2 py-1 text-[10px] font-semibold text-accent-soft transition hover:bg-accent/25"
            >
              Añadir {selectedAssetIds.length} al timeline
            </button>
          ) : undefined
        }
      >
        Biblioteca
      </SectionTitle>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
        <div className="grid grid-cols-2 gap-2">
          {assets.map((asset) => {
            const selected = selectedAssetIds.includes(asset.id)
            return (
              <div
                key={asset.id}
                draggable
                onDragStart={(e) =>
                  setDragPayload(e, {
                    type: 'assets',
                    assetIds: selected && selectedAssetIds.length > 0 ? selectedAssetIds : [asset.id],
                  })
                }
                onClick={(e) => toggleAssetSelection(asset.id, e.shiftKey || e.metaKey || e.ctrlKey)}
                onDoubleClick={() => appendAssetToTimeline(asset)}
                title={`${asset.name} — doble clic para añadir al final`}
                className={[
                  'group relative cursor-grab overflow-hidden rounded-lg border bg-panel-2 transition active:cursor-grabbing',
                  selected ? 'border-accent ring-1 ring-accent' : 'border-line-soft hover:border-line',
                ].join(' ')}
              >
                <div className="relative aspect-video bg-black">
                  {asset.thumbnail ? (
                    <img
                      src={asset.thumbnail}
                      alt={asset.name}
                      className="h-full w-full object-cover"
                      draggable={false}
                    />
                  ) : (
                    <div className="flex h-full items-center justify-center text-ink-faint">
                      <Music4 size={20} />
                    </div>
                  )}

                  {asset.kind === 'sequence' && (
                    <span className="absolute bottom-1 left-1 rounded bg-black/70 px-1 py-px font-mono text-[9px] text-white/90">
                      {asset.frameCount} frames
                    </span>
                  )}
                  {asset.duration !== undefined && asset.kind !== 'sequence' && (
                    <span className="absolute bottom-1 left-1 rounded bg-black/70 px-1 py-px font-mono text-[9px] text-white/90">
                      {asset.duration.toFixed(1)}s
                    </span>
                  )}

                  <div className="absolute right-1 top-1 flex gap-1 opacity-0 transition group-hover:opacity-100">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        appendAssetToTimeline(asset)
                      }}
                      title="Añadir al final de la línea de tiempo"
                      className="rounded bg-black/70 p-1 text-white transition hover:bg-accent"
                    >
                      <Plus size={11} />
                    </button>
                    {!asset.builtIn && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          removeAsset(asset.id)
                        }}
                        title="Quitar de la biblioteca"
                        className="rounded bg-black/70 p-1 text-white transition hover:bg-red-500"
                      >
                        <Trash2 size={11} />
                      </button>
                    )}
                  </div>
                </div>

                <p className="truncate px-1.5 py-1 text-[10.5px] text-ink-dim">{asset.name}</p>
              </div>
            )
          })}
        </div>

        {assets.length === 0 && (
          <p className="py-8 text-center text-xs text-ink-faint">
            Importa fotos para empezar tu secuencia.
          </p>
        )}
      </div>
    </div>
  )
}
