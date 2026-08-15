/**
 * Offline audio mixdown.
 *
 * Renders the project's audio timeline into a single AudioBuffer with an
 * OfflineAudioContext — faster than real time and bit-identical run to run. The
 * scheduling rules mirror `audio/engine.ts` exactly (volume, fades, source offset,
 * looping), so what you heard in preview is what lands in the file.
 */

import type { Project } from '../state/types.ts'
import { assetRegistry } from '../media/assetRegistry.ts'
import { ensureLibrarySound } from '../audio/engine.ts'

export async function renderAudioMix(
  project: Project,
  duration: number,
  sampleRate = 48000,
): Promise<AudioBuffer | null> {
  const audioClips = project.clips.filter((c) => c.kind === 'audio')
  if (audioClips.length === 0 || duration <= 0) return null

  const mutedTracks = new Set(project.tracks.filter((t) => t.muted).map((t) => t.id))
  const length = Math.max(1, Math.ceil(duration * sampleRate))
  const ctx = new OfflineAudioContext(2, length, sampleRate)

  // Gentle master compression guards against clipping when effects stack.
  const master = ctx.createDynamicsCompressor()
  master.threshold.value = -6
  master.ratio.value = 4
  master.connect(ctx.destination)

  let scheduled = 0
  for (const clip of audioClips) {
    if (mutedTracks.has(clip.trackId)) continue
    const buffer = clip.soundId
      ? ensureLibrarySound(clip.soundId)
      : assetRegistry.getAudio(clip.assetId)
    if (!buffer) continue

    const startAt = Math.max(0, clip.start)
    const playDuration = Math.min(clip.duration, duration - startAt)
    if (playDuration <= 0.01) continue

    const volume = clip.volume ?? 1
    const fadeIn = clip.fadeIn ?? 0
    const fadeOut = clip.fadeOut ?? 0
    const sourceBase = Math.max(0, clip.sourceStartSec ?? 0)

    const source = ctx.createBufferSource()
    source.buffer = buffer
    if (sourceBase + playDuration > buffer.duration + 0.01) {
      source.loop = true
      source.loopEnd = buffer.duration
    }

    const gain = ctx.createGain()
    if (fadeIn > 0) {
      gain.gain.setValueAtTime(0.0001, startAt)
      gain.gain.linearRampToValueAtTime(volume, startAt + Math.min(fadeIn, playDuration))
    } else {
      gain.gain.setValueAtTime(volume, startAt)
    }
    if (fadeOut > 0) {
      const fadeStart = startAt + Math.max(0, playDuration - fadeOut)
      gain.gain.setValueAtTime(volume, fadeStart)
      gain.gain.linearRampToValueAtTime(0.0001, startAt + playDuration)
    }

    source.connect(gain)
    gain.connect(master)
    source.start(startAt, Math.min(sourceBase % buffer.duration, buffer.duration - 0.01), playDuration)
    scheduled += 1
  }

  if (scheduled === 0) return null
  return ctx.startRendering()
}

/** Encodes an AudioBuffer as a 16-bit WAV blob — the "audio master" export. */
export function audioBufferToWav(buffer: AudioBuffer): Blob {
  const channels = Math.min(2, buffer.numberOfChannels)
  const sampleRate = buffer.sampleRate
  const frames = buffer.length
  const bytesPerSample = 2
  const blockAlign = channels * bytesPerSample
  const dataSize = frames * blockAlign
  const arrayBuffer = new ArrayBuffer(44 + dataSize)
  const view = new DataView(arrayBuffer)

  const writeString = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i))
  }

  writeString(0, 'RIFF')
  view.setUint32(4, 36 + dataSize, true)
  writeString(8, 'WAVE')
  writeString(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, channels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * blockAlign, true)
  view.setUint16(32, blockAlign, true)
  view.setUint16(34, 16, true)
  writeString(36, 'data')
  view.setUint32(40, dataSize, true)

  let offset = 44
  const channelData = Array.from({ length: channels }, (_, ch) => buffer.getChannelData(ch))
  for (let i = 0; i < frames; i++) {
    for (let ch = 0; ch < channels; ch++) {
      const sample = Math.max(-1, Math.min(1, channelData[ch][i]))
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true)
      offset += bytesPerSample
    }
  }

  return new Blob([arrayBuffer], { type: 'audio/wav' })
}
