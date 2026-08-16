/**
 * Granular frame editor — the stop-motion heart of the app.
 *
 * Shows every photograph of the selected sequence as an editable item: reorder
 * (drag, multi-selection aware), duplicate (reference only — blobs are shared, never
 * copied), delete, enable/disable, exposure holds, reverse, and notes. Every edit
 * re-times the clips that use the sequence immediately.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import {
  SortableContext,
  horizontalListSortingStrategy,
  useSortable,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import {
  ArrowLeftRight,
  Copy,
  Eye,
  EyeOff,
  Film,
  ImagePlus,
  StickyNote,
  Timer,
  Trash2,
  X,
} from 'lucide-react'
import { useStore, findAsset } from '../state/store.ts'
import type { FrameItem, MediaAsset } from '../state/types.ts'
import { useThumbnail, thumbnailStore, makeThumbnail } from '../media/thumbnails.ts'
import { blobStore } from '../media/assetRegistry.ts'
import { persistBlob, persistThumbnail } from '../persistence/projectRepository.ts'
import { uid } from '../state/store.ts'
import { ticksDuration, totalTicks } from '../core/time.ts'
import { materializeDemoAsset } from '../demo/demoProject.ts'

const HOLD_OPTIONS = [1, 2, 3, 4, 6, 8, 12]

function FrameCell({
  frame,
  index,
  selected,
  onSelect,
}: {
  frame: FrameItem
  index: number
  selected: boolean
  onSelect: (e: React.PointerEvent) => void
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: frame.id,
  })
  const thumb = useThumbnail(frame.blobId)

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      {...attributes}
      {...listeners}
      onPointerDownCapture={onSelect}
      title={frame.note ? `Frame ${index + 1} — ${frame.note}` : `Frame ${index + 1}`}
      className={[
        'relative w-[76px] shrink-0 cursor-grab select-none overflow-hidden rounded-md border transition active:cursor-grabbing',
        selected ? 'border-accent ring-1 ring-accent' : 'border-line-soft hover:border-line',
        isDragging ? 'z-20 opacity-80' : '',
        frame.enabled ? '' : 'opacity-40 saturate-0',
      ].join(' ')}
    >
      <div className="aspect-video w-full bg-black">
        {thumb ? (
          <img src={thumb} alt="" draggable={false} className="h-full w-full object-cover" />
        ) : (
          <div className="flex h-full items-center justify-center text-ink-faint">
            <Film size={13} />
          </div>
        )}
      </div>
      <div className="flex items-center justify-between bg-panel-2 px-1 py-0.5">
        <span className="font-mono text-[9px] text-ink-faint">{index + 1}</span>
        <span className="flex items-center gap-0.5">
          {frame.note && <StickyNote size={8} className="text-amber-300/90" />}
          {frame.hold > 1 && (
            <span className="rounded bg-accent/20 px-0.5 font-mono text-[8.5px] text-accent-soft">
              ×{frame.hold}
            </span>
          )}
        </span>
      </div>
    </div>
  )
}

/** Cell width (76px) + gap (6px): the constant the virtual window is built on. */
const CELL_STRIDE = 82
/** Extra cells rendered on each side so scrolling never shows a blank gap. */
const OVERSCAN = 8

/**
 * Windowed rendering for the strip: only the visible frames (plus overscan) mount,
 * so a sequence of a thousand photographs costs ~30 DOM nodes instead of a
 * thousand. Spacers keep the scrollbar geometry identical to the full list, and
 * dnd-kit keeps working because the window re-renders on every scroll — items
 * revealed by its auto-scroll mount in time to become drop targets.
 */
function VirtualStrip({
  frames,
  selectedFrameIds,
  onSelect,
}: {
  frames: FrameItem[]
  selectedFrameIds: string[]
  onSelect: (frame: FrameItem) => (e: React.PointerEvent) => void
}) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const [window, setWindow] = useState({ start: 0, end: 60 })

  const recompute = () => {
    const el = scrollRef.current
    if (!el) return
    const start = Math.max(0, Math.floor(el.scrollLeft / CELL_STRIDE) - OVERSCAN)
    const visible = Math.ceil(el.clientWidth / CELL_STRIDE)
    const end = Math.min(frames.length, start + visible + OVERSCAN * 2)
    setWindow((w) => (w.start === start && w.end === end ? w : { start, end }))
  }

  useEffect(() => {
    recompute()
    const el = scrollRef.current
    if (!el) return
    const onScroll = () => recompute()
    el.addEventListener('scroll', onScroll, { passive: true })
    const observer = new ResizeObserver(recompute)
    observer.observe(el)
    return () => {
      el.removeEventListener('scroll', onScroll)
      observer.disconnect()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- recompute reads refs/state freshly
  }, [frames.length])

  const before = window.start * CELL_STRIDE
  const after = Math.max(0, (frames.length - window.end) * CELL_STRIDE)

  return (
    <div ref={scrollRef} className="flex gap-1.5 overflow-x-auto px-2 py-1.5" data-testid="frame-strip">
      {before > 0 && <div style={{ minWidth: before - 6 }} className="shrink-0" />}
      {frames.slice(window.start, window.end).map((frame, i) => (
        <FrameCell
          key={frame.id}
          frame={frame}
          index={window.start + i}
          selected={selectedFrameIds.includes(frame.id)}
          onSelect={onSelect(frame)}
        />
      ))}
      {after > 0 && <div style={{ minWidth: after - 6 }} className="shrink-0" />}
    </div>
  )
}

function StripToolbar({ asset }: { asset: MediaAsset }) {
  const updateFrames = useStore((s) => s.updateFrames)
  const selectedFrameIds = useStore((s) => s.selectedFrameIds)
  const selectFrames = useStore((s) => s.selectFrames)
  const showToast = useStore((s) => s.showToast)
  const project = useStore((s) => s.project)
  const replaceInput = useRef<HTMLInputElement>(null)

  const frames = asset.frames ?? []
  const selected = frames.filter((f) => selectedFrameIds.includes(f.id))
  const hasSelection = selected.length > 0
  const ticks = totalTicks(frames)

  const withSelection = (fn: (frames: FrameItem[]) => FrameItem[]) =>
    updateFrames(asset.id, fn)

  const duplicate = () =>
    withSelection((fs) => {
      const out: FrameItem[] = []
      for (const f of fs) {
        out.push(f)
        // Duplicating copies the reference, not the blob — same photo, zero bytes.
        if (selectedFrameIds.includes(f.id)) out.push({ ...f, id: uid('frame') })
      }
      return out
    })

  const remove = () => {
    if (selected.length === frames.length) {
      showToast('Una secuencia necesita al menos un frame.')
      return
    }
    withSelection((fs) => fs.filter((f) => !selectedFrameIds.includes(f.id)))
    selectFrames([])
  }

  const toggleEnabled = () => {
    const enable = selected.some((f) => !f.enabled)
    withSelection((fs) =>
      fs.map((f) => (selectedFrameIds.includes(f.id) ? { ...f, enabled: enable } : f)),
    )
  }

  const setHold = (hold: number) =>
    withSelection((fs) =>
      fs.map((f) => (selectedFrameIds.includes(f.id) ? { ...f, hold } : f)),
    )

  const reverse = () =>
    withSelection((fs) => {
      if (selected.length < 2) return [...fs].reverse()
      // Reverse only the selected frames, in place.
      const idxs = fs.map((f, i) => (selectedFrameIds.includes(f.id) ? i : -1)).filter((i) => i >= 0)
      const out = [...fs]
      for (let i = 0; i < idxs.length; i++) out[idxs[i]] = fs[idxs[idxs.length - 1 - i]]
      return out
    })

  const editNote = () => {
    if (selected.length !== 1) return
    const current = selected[0].note ?? ''
    // prompt() keeps this dependency-free; a dedicated popover can replace it later.
    const next = window.prompt('Nota para este frame:', current)
    if (next === null) return
    withSelection((fs) =>
      fs.map((f) =>
        f.id === selected[0].id ? { ...f, note: next.trim() || undefined } : f,
      ),
    )
  }

  const replaceImage = async (file: File | undefined) => {
    if (!file || selected.length !== 1) return
    try {
      const probe = await createImageBitmap(file, { resizeWidth: 384, resizeQuality: 'low' })
      const thumbnail = makeThumbnail(probe, probe.width, probe.height)
      probe.close()
      const blobId = uid('blob')
      blobStore.put(blobId, file)
      thumbnailStore.set(blobId, thumbnail)
      // Commit the bytes before the frame points at them: a frame referencing a
      // blob that never landed is the corruption this whole pass is about.
      const [blobOk, thumbOk] = await Promise.all([
        persistBlob(blobId, file),
        persistThumbnail(blobId, thumbnail),
      ])
      withSelection((fs) =>
        fs.map((f) => (f.id === selected[0].id ? { ...f, blobId } : f)),
      )
      showToast(
        blobOk && thumbOk
          ? 'Imagen sustituida.'
          : 'Imagen sustituida en memoria, pero NO se pudo guardar en disco. Reintenta desde la barra superior.',
      )
    } catch {
      showToast('No se pudo leer la imagen.')
    }
  }

  return (
    <div className="flex shrink-0 items-center gap-1 border-b border-line-soft px-2 py-1">
      <span className="mr-1 max-w-[150px] truncate text-[10.5px] font-medium text-ink-dim">
        {asset.name}
      </span>
      <span className="mr-2 font-mono text-[9.5px] text-ink-faint">
        {frames.length} fotos · {ticks} ticks · {ticksDuration(ticks, project.fps).toFixed(1)}s
      </span>

      <button type="button" onClick={duplicate} disabled={!hasSelection} title="Duplicar selección (comparte la foto, no copia bytes)" className="strip-btn">
        <Copy size={12} />
      </button>
      <button type="button" onClick={remove} disabled={!hasSelection} title="Eliminar selección" className="strip-btn hover:!text-red-300">
        <Trash2 size={12} />
      </button>
      <button type="button" onClick={toggleEnabled} disabled={!hasSelection} title="Activar/desactivar (un frame desactivado no se reproduce ni exporta)" className="strip-btn">
        {selected.some((f) => !f.enabled) ? <Eye size={12} /> : <EyeOff size={12} />}
      </button>
      <button type="button" onClick={reverse} title={hasSelection && selected.length > 1 ? 'Invertir orden de la selección' : 'Invertir toda la secuencia'} className="strip-btn">
        <ArrowLeftRight size={12} />
      </button>
      <button type="button" onClick={editNote} disabled={selected.length !== 1} title="Nota del frame" className="strip-btn">
        <StickyNote size={12} />
      </button>
      <button type="button" onClick={() => replaceInput.current?.click()} disabled={selected.length !== 1} title="Sustituir la imagen de este frame" className="strip-btn">
        <ImagePlus size={12} />
      </button>
      <input
        ref={replaceInput}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          void replaceImage(e.target.files?.[0])
          e.target.value = ''
        }}
      />

      <span className="mx-1 h-4 w-px bg-line" />
      <Timer size={11} className="text-ink-faint" />
      <span className="text-[9.5px] text-ink-faint">Hold</span>
      {HOLD_OPTIONS.map((h) => (
        <button
          key={h}
          type="button"
          disabled={!hasSelection}
          onClick={() => setHold(h)}
          title={`Mantener ${h} tick${h > 1 ? 's' : ''} cada frame seleccionado`}
          className={[
            'rounded px-1 py-0.5 font-mono text-[9.5px] transition disabled:opacity-30',
            hasSelection && selected.every((f) => f.hold === h)
              ? 'bg-accent text-white'
              : 'bg-panel-3 text-ink-dim hover:text-ink',
          ].join(' ')}
        >
          {h}
        </button>
      ))}

      <span className="ml-auto text-[9.5px] text-ink-faint">
        {hasSelection ? `${selected.length} seleccionados` : 'Clic = seleccionar · Ctrl = añadir · Shift = rango'}
      </span>
    </div>
  )
}

export function FrameStrip() {
  const project = useStore((s) => s.project)
  const selectedClipId = useStore((s) => s.selectedClipId)
  const frameEditorAssetId = useStore((s) => s.frameEditorAssetId)
  const selectedFrameIds = useStore((s) => s.selectedFrameIds)
  const selectFrames = useStore((s) => s.selectFrames)
  const updateFrames = useStore((s) => s.updateFrames)
  const setFrameEditorAsset = useStore((s) => s.setFrameEditorAsset)
  const addAssets = useStore((s) => s.addAssets)
  const showToast = useStore((s) => s.showToast)
  const [materializing, setMaterializing] = useState(false)
  const lastClickedRef = useRef<string | null>(null)

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }))

  // Which asset the strip edits: explicit choice, else the selected sequence clip's.
  const asset = useMemo(() => {
    if (frameEditorAssetId) return findAsset(project, frameEditorAssetId)
    const clip = project.clips.find((c) => c.id === selectedClipId)
    if (clip?.kind === 'sequence') return findAsset(project, clip.assetId)
    return undefined
  }, [project, frameEditorAssetId, selectedClipId])

  if (!asset || (asset.kind !== 'sequence' && asset.kind !== 'image')) return null

  // Provider-based demo sequences are procedural; offer an editable copy instead of
  // pretending their frames can be edited in place.
  if (!asset.frames) {
    return (
      <div className="flex shrink-0 items-center gap-3 border-t border-line bg-panel px-3 py-2">
        <Film size={13} className="text-ink-faint" />
        <p className="text-[11px] text-ink-faint">
          <span className="text-ink-dim">{asset.name}</span> es una secuencia de demostración
          generada por código. Crea una copia editable para reordenar, duplicar o cambiar holds.
        </p>
        <button
          type="button"
          disabled={materializing}
          onClick={() => {
            setMaterializing(true)
            void materializeDemoAsset(asset.id)
              .then((copy) => {
                if (!copy) {
                  showToast('No se pudo crear la copia editable.')
                  return
                }
                addAssets([copy])
                setFrameEditorAsset(copy.id)
                showToast('Copia editable creada en la biblioteca.')
              })
              .finally(() => setMaterializing(false))
          }}
          className="rounded-md bg-accent/15 px-2.5 py-1 text-[10.5px] font-semibold text-accent-soft transition hover:bg-accent/25 disabled:opacity-50"
        >
          {materializing ? 'Creando…' : 'Crear copia editable'}
        </button>
        <button
          type="button"
          onClick={() => setFrameEditorAsset(null)}
          className="ml-auto rounded p-1 text-ink-faint hover:text-ink"
          title="Cerrar"
        >
          <X size={12} />
        </button>
      </div>
    )
  }

  const frames = asset.frames

  const onSelect = (frame: FrameItem) => (e: React.PointerEvent) => {
    const additive = e.ctrlKey || e.metaKey
    const range = e.shiftKey
    if (range && lastClickedRef.current) {
      const a = frames.findIndex((f) => f.id === lastClickedRef.current)
      const b = frames.findIndex((f) => f.id === frame.id)
      if (a >= 0 && b >= 0) {
        const [lo, hi] = a < b ? [a, b] : [b, a]
        selectFrames(frames.slice(lo, hi + 1).map((f) => f.id))
        return
      }
    }
    lastClickedRef.current = frame.id
    if (additive) {
      selectFrames(
        selectedFrameIds.includes(frame.id)
          ? selectedFrameIds.filter((id) => id !== frame.id)
          : [...selectedFrameIds, frame.id],
      )
    } else if (!selectedFrameIds.includes(frame.id)) {
      selectFrames([frame.id])
    }
  }

  const onDragEnd = (event: DragEndEvent) => {
    const { active, over } = event
    if (!over || active.id === over.id) return

    const moving = selectedFrameIds.includes(String(active.id))
      ? selectedFrameIds
      : [String(active.id)]
    const targetIndex = frames.findIndex((f) => f.id === over.id)
    if (targetIndex < 0) return

    updateFrames(asset.id, (fs) => {
      // Multi-selection block move: extract the moving frames in order, then insert
      // them together where the drop landed.
      const movingSet = new Set(moving)
      const block = fs.filter((f) => movingSet.has(f.id))
      const rest = fs.filter((f) => !movingSet.has(f.id))
      const overIsMoving = movingSet.has(String(over.id))
      const anchor = overIsMoving ? targetIndex : rest.findIndex((f) => f.id === over.id)
      const insertAt = Math.max(0, Math.min(rest.length, anchor < 0 ? rest.length : anchor + (targetIndex > fs.findIndex((f) => f.id === active.id) ? 1 : 0)))
      return [...rest.slice(0, insertAt), ...block, ...rest.slice(insertAt)]
    })
  }

  return (
    <div className="shrink-0 border-t border-line bg-panel">
      <StripToolbar asset={asset} />
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <SortableContext items={frames.map((f) => f.id)} strategy={horizontalListSortingStrategy}>
          <VirtualStrip
            frames={frames}
            selectedFrameIds={selectedFrameIds}
            onSelect={onSelect}
          />
        </SortableContext>
      </DndContext>
    </div>
  )
}
