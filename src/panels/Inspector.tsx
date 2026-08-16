import { MousePointer2, Trash2 } from 'lucide-react'
import {
  useStore,
  assetTicks,
  findAsset,
  retimeClipForAsset,
  sourceLimitsFor,
} from '../state/store.ts'
import { getEffect } from '../effects/catalog.ts'
import { TEXT_FONTS } from '../text/presets.ts'
import { DEFAULT_TRANSFORM } from '../state/factories.ts'
import { resizeClipRight } from '../state/clipOps.ts'
import { ColorField, EmptyHint, SectionTitle, Segmented, Slider, Toggle } from '../ui/primitives'
import type { Clip } from '../state/types.ts'

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="border-b border-line-soft px-4 py-3 last:border-b-0">
      <h4 className="mb-2.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-ink-faint">
        {title}
      </h4>
      <div className="flex flex-col gap-3">{children}</div>
    </div>
  )
}

function MediaProperties({ clip }: { clip: Clip }) {
  const updateClip = useStore((s) => s.updateClip)
  const pushHistory = useStore((s) => s.pushHistory)
  const project = useStore((s) => s.project)

  const transform = clip.transform ?? DEFAULT_TRANSFORM
  const patch = (next: Partial<typeof transform>) =>
    updateClip(clip.id, { transform: { ...transform, ...next } })

  const ticks = assetTicks(findAsset(project, clip.assetId))
  const remainingTicks = Math.max(0, ticks - Math.floor(clip.sourceTickOffset ?? 0))

  /**
   * Duration is derived from the source window, not stored independently: changing
   * speed re-times the clip through the same rules split and trim use, so a pinned
   * (split/trimmed) clip keeps showing exactly its own range.
   */
  const setSpeed = (speed: number) => {
    if (clip.assetId) {
      updateClip(clip.id, retimeClipForAsset(project, { ...clip, speed }))
    } else {
      updateClip(clip.id, { speed, duration: clip.duration })
    }
  }

  return (
    <>
      <Group title="Posición y tamaño">
        <Slider
          label="Posición X"
          min={-project.width / 2}
          max={project.width / 2}
          step={1}
          value={transform.x}
          onCommit={pushHistory}
          onChange={(x) => patch({ x })}
          format={(v) => `${Math.round(v)} px`}
        />
        <Slider
          label="Posición Y"
          min={-project.height / 2}
          max={project.height / 2}
          step={1}
          value={transform.y}
          onCommit={pushHistory}
          onChange={(y) => patch({ y })}
          format={(v) => `${Math.round(v)} px`}
        />
        <Slider
          label="Escala"
          min={0.1}
          max={3}
          value={transform.scale}
          onCommit={pushHistory}
          onChange={(scale) => patch({ scale })}
          format={(v) => `${Math.round(v * 100)}%`}
        />
        <Slider
          label="Rotación"
          min={-180}
          max={180}
          step={1}
          value={transform.rotation}
          onCommit={pushHistory}
          onChange={(rotation) => patch({ rotation })}
          format={(v) => `${Math.round(v)}°`}
        />
        <Slider
          label="Opacidad"
          min={0}
          max={1}
          value={transform.opacity}
          onCommit={pushHistory}
          onChange={(opacity) => patch({ opacity })}
          format={(v) => `${Math.round(v * 100)}%`}
        />
      </Group>

      <Group title="Tiempo">
        <Slider
          label="Velocidad"
          min={0.25}
          max={3}
          step={0.05}
          value={clip.speed ?? 1}
          onCommit={pushHistory}
          onChange={setSpeed}
          format={(v) => `${v.toFixed(2)}×`}
        />
        {clip.kind !== 'sequence' && (
          <Slider
            label="Duración"
            min={0.1}
            max={30}
            step={0.05}
            value={clip.duration}
            onCommit={pushHistory}
            // Goes through the same clamp as an edge drag: the slot can never
            // reserve more time than the medium behind it actually has.
            onChange={(duration) =>
              updateClip(clip.id, resizeClipRight(clip, duration, sourceLimitsFor(project, clip)))
            }
            format={(v) => `${v.toFixed(2)} s`}
          />
        )}
        {clip.kind === 'sequence' && (
          <p className="font-mono text-[10.5px] text-ink-faint">
            {remainingTicks} ticks · {clip.fps} FPS · la duración sale de los frames y sus holds
          </p>
        )}
      </Group>

      {clip.kind === 'video' && findAsset(project, clip.assetId)?.hasEmbeddedAudio && (
        <Group title="Audio del vídeo">
          <Toggle
            checked={clip.videoAudioEnabled !== false}
            onChange={(enabled) => {
              pushHistory()
              updateClip(clip.id, { videoAudioEnabled: enabled })
            }}
            label={
              clip.videoAudioEnabled !== false
                ? 'Pista de audio del archivo activada'
                : 'Pista de audio del archivo silenciada'
            }
          />
          <Slider
            label="Volumen"
            min={0}
            max={1.5}
            value={clip.volume ?? 1}
            onCommit={pushHistory}
            onChange={(volume) => updateClip(clip.id, { volume })}
            format={(v) => `${Math.round(v * 100)}%`}
          />
          {(clip.speed ?? 1) !== 1 && (
            <p className="text-[10.5px] leading-relaxed text-amber-300/90">
              A {(clip.speed ?? 1).toFixed(2)}× el audio cambia de tono: todavía no hay
              time-stretch con preservación de pitch.
            </p>
          )}
        </Group>
      )}
    </>
  )
}

function EffectProperties({ clip }: { clip: Clip }) {
  const updateClip = useStore((s) => s.updateClip)
  const pushHistory = useStore((s) => s.pushHistory)
  const def = getEffect(clip.effectId)
  if (!def || !clip.params) return null

  const params = clip.params
  const patch = (next: Partial<typeof params>) =>
    updateClip(clip.id, { params: { ...params, ...next } })
  const has = (control: string) => def.controls.includes(control as never)

  return (
    <>
      <Group title={`${def.icon} ${def.name}`}>
        <p className="-mt-1 text-[11px] leading-relaxed text-ink-faint">{def.description}</p>

        {has('variant') && def.variants && (
          <Segmented
            size="sm"
            value={params.variant ?? def.variants[0].id}
            onChange={(variant) => {
              pushHistory()
              patch({ variant })
            }}
            options={def.variants.map((v) => ({ value: v.id, label: v.label }))}
          />
        )}

        {has('intensity') && (
          <Slider
            label="Intensidad"
            min={0}
            max={1}
            value={params.intensity}
            onCommit={pushHistory}
            onChange={(intensity) => patch({ intensity })}
            format={(v) => `${Math.round(v * 100)}%`}
          />
        )}

        {has('size') && (
          <Slider
            label="Tamaño"
            min={0.05}
            max={1}
            value={params.size}
            onCommit={pushHistory}
            onChange={(size) => patch({ size })}
            format={(v) => `${Math.round(v * 100)}%`}
          />
        )}

        {has('color') && (
          <ColorField
            label="Color"
            value={params.color}
            onChange={(color) => patch({ color })}
            swatches={['#4dd2ff', '#7c5cff', '#ff8a2b', '#ffd25a', '#ffffff']}
          />
        )}

        {has('position') && (
          <>
            <Slider
              label="Posición X"
              min={0}
              max={1}
              value={params.x}
              onCommit={pushHistory}
              onChange={(x) => patch({ x })}
              format={(v) => `${Math.round(v * 100)}%`}
            />
            <Slider
              label="Posición Y"
              min={0}
              max={1}
              value={params.y}
              onCommit={pushHistory}
              onChange={(y) => patch({ y })}
              format={(v) => `${Math.round(v * 100)}%`}
            />
          </>
        )}

        {has('duration') && (
          <Slider
            label="Duración"
            min={0.1}
            max={8}
            step={0.05}
            value={clip.duration}
            onCommit={pushHistory}
            onChange={(duration) => updateClip(clip.id, resizeClipRight(clip, duration))}
            format={(v) => `${v.toFixed(2)} s`}
          />
        )}
      </Group>
    </>
  )
}

function TextProperties({ clip }: { clip: Clip }) {
  const updateClip = useStore((s) => s.updateClip)
  const pushHistory = useStore((s) => s.pushHistory)
  if (!clip.text) return null

  const text = clip.text
  const patch = (next: Partial<typeof text>) => updateClip(clip.id, { text: { ...text, ...next } })

  return (
    <>
      <Group title="Texto">
        <textarea
          value={text.content}
          onChange={(e) => patch({ content: e.target.value })}
          onFocus={pushHistory}
          rows={2}
          className="w-full resize-none rounded-lg border border-line bg-panel-2 px-2.5 py-2 text-sm text-ink outline-none transition focus:border-accent"
        />
        <label className="block">
          <span className="mb-1.5 block text-xs text-ink-dim">Fuente</span>
          <select
            value={text.font}
            onChange={(e) => {
              pushHistory()
              patch({ font: e.target.value })
            }}
            className="w-full rounded-lg border border-line bg-panel-2 px-2.5 py-2 text-xs text-ink outline-none transition focus:border-accent"
          >
            {TEXT_FONTS.map((font) => (
              <option key={font.id} value={font.id}>
                {font.label}
              </option>
            ))}
          </select>
        </label>
        <Slider
          label="Tamaño"
          min={16}
          max={220}
          step={1}
          value={text.size}
          onCommit={pushHistory}
          onChange={(size) => patch({ size })}
          format={(v) => `${Math.round(v)} px`}
        />
        <ColorField label="Color" value={text.color} onChange={(color) => patch({ color })} />
      </Group>

      <Group title="Posición">
        <Slider
          label="Horizontal"
          min={0}
          max={1}
          value={text.x}
          onCommit={pushHistory}
          onChange={(x) => patch({ x })}
          format={(v) => `${Math.round(v * 100)}%`}
        />
        <Slider
          label="Vertical"
          min={0}
          max={1}
          value={text.y}
          onCommit={pushHistory}
          onChange={(y) => patch({ y })}
          format={(v) => `${Math.round(v * 100)}%`}
        />
        <Slider
          label="Duración"
          min={0.2}
          max={20}
          step={0.05}
          value={clip.duration}
          onCommit={pushHistory}
          onChange={(duration) => updateClip(clip.id, { duration })}
          format={(v) => `${v.toFixed(2)} s`}
        />
      </Group>
    </>
  )
}

function AudioProperties({ clip }: { clip: Clip }) {
  const updateClip = useStore((s) => s.updateClip)
  const pushHistory = useStore((s) => s.pushHistory)

  return (
    <Group title="Audio">
      <Slider
        label="Volumen"
        min={0}
        max={1.5}
        value={clip.volume ?? 1}
        onCommit={pushHistory}
        onChange={(volume) => updateClip(clip.id, { volume })}
        format={(v) => `${Math.round(v * 100)}%`}
      />
      <Slider
        label="Fade in"
        min={0}
        max={Math.max(0.5, clip.duration / 2)}
        step={0.05}
        value={clip.fadeIn ?? 0}
        onCommit={pushHistory}
        onChange={(fadeIn) => updateClip(clip.id, { fadeIn })}
        format={(v) => `${v.toFixed(2)} s`}
      />
      <Slider
        label="Fade out"
        min={0}
        max={Math.max(0.5, clip.duration / 2)}
        step={0.05}
        value={clip.fadeOut ?? 0}
        onCommit={pushHistory}
        onChange={(fadeOut) => updateClip(clip.id, { fadeOut })}
        format={(v) => `${v.toFixed(2)} s`}
      />
      <Slider
        label="Duración"
        min={0.1}
        max={40}
        step={0.05}
        value={clip.duration}
        onCommit={pushHistory}
        onChange={(duration) => updateClip(clip.id, { duration })}
        format={(v) => `${v.toFixed(2)} s`}
      />
      <p className="text-[10.5px] leading-relaxed text-ink-faint">
        Los cambios de volumen y fades se escuchan al volver a reproducir.
      </p>
    </Group>
  )
}

export function Inspector() {
  const project = useStore((s) => s.project)
  const selectedClipId = useStore((s) => s.selectedClipId)
  const removeClip = useStore((s) => s.removeClip)
  const clip = project.clips.find((c) => c.id === selectedClipId)

  return (
    <aside className="flex h-full w-[268px] shrink-0 flex-col border-l border-line bg-panel">
      <SectionTitle
        action={
          clip ? (
            <button
              type="button"
              onClick={() => removeClip(clip.id)}
              title="Eliminar clip"
              className="rounded-md p-1 text-ink-faint transition hover:bg-red-500/10 hover:text-red-300"
            >
              <Trash2 size={13} />
            </button>
          ) : undefined
        }
      >
        Propiedades
      </SectionTitle>

      {!clip && (
        <EmptyHint
          icon={<MousePointer2 size={22} />}
          title="Nada seleccionado"
          body="Haz clic en un clip de la línea de tiempo para ajustar sus propiedades."
        />
      )}

      {clip && (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="border-b border-line-soft px-4 pb-3">
            <p className="truncate text-sm font-semibold text-ink">{clip.name}</p>
            <p className="mt-0.5 font-mono text-[10.5px] text-ink-faint">
              {clip.start.toFixed(2)}s → {(clip.start + clip.duration).toFixed(2)}s
            </p>
          </div>

          {(clip.kind === 'sequence' || clip.kind === 'image' || clip.kind === 'video') && (
            <MediaProperties clip={clip} />
          )}
          {clip.kind === 'effect' && <EffectProperties clip={clip} />}
          {clip.kind === 'text' && <TextProperties clip={clip} />}
          {clip.kind === 'audio' && <AudioProperties clip={clip} />}
        </div>
      )}
    </aside>
  )
}
