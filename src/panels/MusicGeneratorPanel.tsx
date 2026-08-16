/**
 * Parametric music generator UI.
 *
 * Every knob feeds `renderMusic` (pure, seeded); "Generar" renders offline,
 * persists the result as a WAV blob (atomic, like any import) and adds an asset +
 * looping clip on the music track. The generator parameters are stored on the
 * asset, so a generated piece can be reloaded into the panel and tweaked.
 */

import { useState } from 'react'
import { Dices, Music2, Play, Square } from 'lucide-react'
import { useStore, uid } from '../state/store.ts'
import { transport } from '../state/transport.ts'
import { assetRegistry, blobStore, computePeaks } from '../media/assetRegistry.ts'
import { getAudioContext, resumeAudio } from '../audio/engine.ts'
import { audioBufferToWav } from '../export/audioMixdown.ts'
import { persistBlob } from '../persistence/projectRepository.ts'
import {
  DEFAULT_MUSIC_PARAMS,
  MUSIC_PRESETS,
  renderMusicBuffer,
  type MusicParams,
} from '../audio/musicGenerator.ts'
import { Segmented, Slider, Toggle } from '../ui/primitives'
import type { MediaAsset } from '../state/types.ts'

const NOTE_NAMES = ['La', 'La#', 'Si', 'Do', 'Do#', 'Re', 'Re#', 'Mi', 'Fa', 'Fa#', 'Sol', 'Sol#']

function noteName(semitones: number): string {
  const idx = ((semitones % 12) + 12) % 12
  const octave = 4 + Math.floor((semitones + 9) / 12)
  return `${NOTE_NAMES[idx]}${octave}`
}

export function MusicGeneratorPanel() {
  const addAssets = useStore((s) => s.addAssets)
  const addClip = useStore((s) => s.addClip)
  const addTrack = useStore((s) => s.addTrack)
  const project = useStore((s) => s.project)
  const showToast = useStore((s) => s.showToast)

  const [params, setParams] = useState<MusicParams>({ ...DEFAULT_MUSIC_PARAMS })
  const [presetId, setPresetId] = useState('heroico')
  const [busy, setBusy] = useState(false)
  const [previewing, setPreviewing] = useState<AudioBufferSourceNode | null>(null)

  const patch = (next: Partial<MusicParams>) => setParams((p) => ({ ...p, ...next }))

  const applyPreset = (id: string) => {
    setPresetId(id)
    const preset = MUSIC_PRESETS[id]
    if (preset) {
      setParams((p) => ({ ...p, ...preset, duration: p.duration, seed: p.seed }))
    }
  }

  const stopPreview = () => {
    try {
      previewing?.stop()
    } catch {
      /* already stopped */
    }
    setPreviewing(null)
  }

  const preview = async () => {
    if (previewing) {
      stopPreview()
      return
    }
    await resumeAudio()
    const ctx = getAudioContext()
    // Preview a short slice so tweaking stays fast; the full render happens on add.
    const buffer = renderMusicBuffer({ ...params, duration: Math.min(params.duration, 6) }, ctx)
    const source = ctx.createBufferSource()
    source.buffer = buffer
    const gain = ctx.createGain()
    gain.gain.value = 0.85
    source.connect(gain)
    gain.connect(ctx.destination)
    source.onended = () => setPreviewing(null)
    source.start()
    setPreviewing(source)
  }

  const musicTrackId = (): string => {
    const existing = project.tracks.find((t) => t.kind === 'audio' && t.audioRole === 'music')
    if (existing) return existing.id
    const fallback = project.tracks.filter((t) => t.kind === 'audio').pop()
    return fallback?.id ?? addTrack('audio', 'MÚSICA', { audioRole: 'music' })
  }

  const generate = async () => {
    setBusy(true)
    stopPreview()
    try {
      await resumeAudio()
      const ctx = getAudioContext()
      const buffer = renderMusicBuffer(params, ctx)
      const wav = audioBufferToWav(buffer)

      const assetId = uid('asset')
      const blobId = uid('blob')
      blobStore.put(blobId, wav)
      const persisted = await persistBlob(blobId, wav)
      assetRegistry.setAudio(assetId, buffer, computePeaks(buffer))

      const count = project.assets.filter((a) => a.name.startsWith('Música ')).length + 1
      const label = MUSIC_PRESETS[presetId]?.label ?? 'Personalizada'
      const asset: MediaAsset = {
        id: assetId,
        kind: 'audio',
        name: `Música ${count} (${label})`,
        frameCount: 0,
        duration: buffer.duration,
        blobId,
        musicParams: { ...params },
      }
      addAssets([asset])
      addClip({
        id: uid('clip'),
        trackId: musicTrackId(),
        kind: 'audio',
        name: asset.name,
        start: Math.max(0, transport.getTime()),
        duration: buffer.duration,
        assetId,
        sourceStartSec: 0,
        volume: 0.9,
        fadeIn: 0.2,
        fadeOut: 0.6,
        // Beds are meant to repeat when stretched — explicit, per the loop rule.
        loop: true,
      })
      showToast(
        persisted
          ? `"${asset.name}" generada (${buffer.duration.toFixed(0)}s, semilla ${params.seed}).`
          : 'Música generada pero NO guardada en disco (¿sin espacio?). Reintenta desde la barra superior.',
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mx-4 flex flex-col gap-3 rounded-xl border border-line-soft bg-panel-2 p-3">
      <div className="flex items-center gap-2">
        <Music2 size={13} className="text-ink-dim" />
        <span className="text-xs font-semibold text-ink">Música procedimental</span>
      </div>

      <Segmented
        size="sm"
        value={presetId}
        onChange={applyPreset}
        options={Object.entries(MUSIC_PRESETS).map(([id, p]) => ({ value: id, label: p.label }))}
      />

      <Slider
        label="BPM"
        min={60}
        max={180}
        step={1}
        value={params.bpm}
        onChange={(bpm) => patch({ bpm })}
        format={(v) => `${Math.round(v)}`}
      />
      <div className="flex items-center gap-2">
        <span className="text-[10.5px] text-ink-dim">Compás</span>
        <Segmented
          size="sm"
          value={params.beatsPerBar}
          onChange={(beatsPerBar) => patch({ beatsPerBar })}
          options={[
            { value: 3, label: '3/4' },
            { value: 4, label: '4/4' },
          ]}
        />
        <span className="ml-auto text-[10.5px] text-ink-dim">Escala</span>
        <select
          value={params.scale}
          onChange={(e) => patch({ scale: e.target.value as MusicParams['scale'] })}
          className="rounded-lg border border-line bg-panel-3 px-1.5 py-1 text-[10.5px] text-ink outline-none"
        >
          <option value="minor">Menor</option>
          <option value="major">Mayor</option>
          <option value="pentMinor">Pent. menor</option>
          <option value="dorian">Dórica</option>
          <option value="phrygian">Frigia</option>
        </select>
      </div>
      <Slider
        label="Tonalidad"
        min={-24}
        max={0}
        step={1}
        value={params.rootSemitones}
        onChange={(rootSemitones) => patch({ rootSemitones })}
        format={(v) => noteName(Math.round(v))}
      />
      <Slider
        label="Intensidad"
        min={0}
        max={1}
        value={params.intensity}
        onChange={(intensity) => patch({ intensity })}
        format={(v) => `${Math.round(v * 100)}%`}
      />
      <Slider
        label="Duración"
        min={4}
        max={40}
        step={1}
        value={params.duration}
        onChange={(duration) => patch({ duration })}
        format={(v) => `${Math.round(v)}s`}
      />

      <div className="flex items-center gap-2">
        <span className="text-[10.5px] text-ink-dim">Semilla</span>
        <input
          type="number"
          value={params.seed}
          onChange={(e) => patch({ seed: Math.max(0, Math.floor(Number(e.target.value) || 0)) })}
          className="w-24 rounded-lg border border-line bg-panel-3 px-2 py-1 font-mono text-[11px] text-ink outline-none"
          data-testid="music-seed"
        />
        <button
          type="button"
          onClick={() => patch({ seed: Math.floor(Math.random() * 1e9) })}
          title="Semilla aleatoria"
          className="rounded-lg border border-line p-1.5 text-ink-dim transition hover:text-ink"
        >
          <Dices size={13} />
        </button>
        <span className="ml-auto text-[9.5px] text-ink-faint">misma semilla = misma pieza</span>
      </div>

      <div className="grid grid-cols-2 gap-1.5">
        <Toggle
          checked={params.layers.drums}
          onChange={(drums) => patch({ layers: { ...params.layers, drums } })}
          label="Percusión"
        />
        <Toggle
          checked={params.layers.bass}
          onChange={(bass) => patch({ layers: { ...params.layers, bass } })}
          label="Bajo"
        />
        <Toggle
          checked={params.layers.pad}
          onChange={(pad) => patch({ layers: { ...params.layers, pad } })}
          label="Pad"
        />
        <Toggle
          checked={params.layers.lead}
          onChange={(lead) => patch({ layers: { ...params.layers, lead } })}
          label="Melodía"
        />
      </div>

      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => void preview()}
          className="flex items-center justify-center gap-1.5 rounded-lg border border-line px-3 py-2 text-xs font-medium text-ink-dim transition hover:border-accent/50 hover:text-ink"
        >
          {previewing ? <Square size={11} fill="currentColor" /> : <Play size={11} fill="currentColor" />}
          {previewing ? 'Parar' : 'Probar'}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void generate()}
          data-testid="music-generate"
          className="flex flex-1 items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-accent to-accent-2 px-3 py-2 text-xs font-semibold text-white transition hover:brightness-110 disabled:opacity-50"
        >
          {busy ? 'Generando…' : 'Generar y añadir'}
        </button>
      </div>

      <p className="text-[10.5px] leading-relaxed text-ink-faint">
        Síntesis 100 % local y determinista: sin samples, sin melodías de terceros.
        La pieza se guarda como WAV en la biblioteca y entra en bucle explícito.
      </p>
    </div>
  )
}
