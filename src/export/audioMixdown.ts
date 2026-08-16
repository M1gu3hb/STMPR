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
import { getAudioContext, processedBufferForClip } from '../audio/engine.ts'
import {
  audibleClips,
  curveIsFlat,
  sampleGainCurve,
  samplePanCurve,
  voiceIntervals,
} from '../audio/mixGraph.ts'
import { embeddedAudioKey, ensureEmbeddedAudio } from '../media/videoDecoder.ts'
import { computePeaks } from '../media/assetRegistry.ts'

/**
 * Decodes any embedded video audio the mix needs, before rendering starts.
 * The offline render is synchronous once scheduled, so this has to run first.
 */
export async function prepareEmbeddedAudio(project: Project): Promise<void> {
  const ctx = getAudioContext()
  const pending = project.clips
    .filter((c) => c.kind === 'video' && c.assetId && c.videoAudioEnabled !== false)
    .map((c) => c.assetId as string)
    .filter((assetId, index, all) => all.indexOf(assetId) === index)
    .filter((assetId) => !assetRegistry.getAudio(embeddedAudioKey(assetId)))

  await Promise.all(
    pending.map(async (assetId) => {
      const buffer = await ensureEmbeddedAudio(assetId, ctx)
      if (buffer) {
        assetRegistry.setAudio(embeddedAudioKey(assetId), buffer, computePeaks(buffer))
      }
    }),
  )
}

export async function renderAudioMix(
  project: Project,
  duration: number,
  sampleRate = 48000,
  range?: { start: number; end: number },
): Promise<AudioBuffer | null> {
  // Ranged export: the mix covers [start, end) and its output timeline starts at 0.
  const rangeStart = range?.start ?? 0
  const rangeEnd = range?.end ?? duration
  const mixDuration = Math.max(0, rangeEnd - rangeStart)
  if (mixDuration <= 0) return null
  // Video audio has to be decoded before the offline graph is wired up.
  await prepareEmbeddedAudio(project)

  const clips = audibleClips(project)
  if (clips.length === 0) return null

  const length = Math.max(1, Math.ceil(mixDuration * sampleRate))
  const ctx = new OfflineAudioContext(2, length, sampleRate)

  // Same clipping protection as the live master bus, so preview loudness and the
  // exported file match.
  const master = ctx.createDynamicsCompressor()
  master.threshold.value = -6
  master.ratio.value = 12
  master.attack.value = 0.002
  master.release.value = 0.16
  master.connect(ctx.destination)

  const intervals = voiceIntervals(project)
  let scheduled = 0
  for (const clip of clips) {
    const buffer =
      clip.kind === 'video'
        ? assetRegistry.getAudio(embeddedAudioKey(clip.assetId ?? ''))
        : await processedBufferForClip(clip)
    if (!buffer) continue

    // Overlap of the clip with the export range, in project time.
    const visibleStart = Math.max(clip.start, rangeStart)
    const visibleEnd = Math.min(clip.start + clip.duration, rangeEnd)
    const playDuration = visibleEnd - visibleStart
    if (playDuration <= 0.01) continue

    const playOffset = visibleStart - clip.start
    const startAt = visibleStart - rangeStart
    const speedFactor = clip.kind === 'video' ? (clip.speed ?? 1) : 1
    const sourceBase = Math.max(0, clip.sourceStartSec ?? 0) + playOffset * speedFactor

    const source = ctx.createBufferSource()
    source.buffer = buffer
    // Same rule as playback: looping is explicit, never inferred from the slot.
    if (clip.loop === true) {
      source.loop = true
      source.loopEnd = buffer.duration
    }
    if (clip.kind === 'video') source.playbackRate.value = clip.speed ?? 1

    // Identical envelope arithmetic to the live engine: keyframes, fades, track
    // gain/pan and ducking all come from the shared mixGraph samplers.
    const window = { playOffset, playDuration }
    const gain = ctx.createGain()
    const gainCurve = sampleGainCurve(project, clip, window, intervals)
    if (curveIsFlat(gainCurve)) {
      gain.gain.setValueAtTime(gainCurve[0], startAt)
    } else {
      gain.gain.setValueCurveAtTime(gainCurve, startAt, playDuration)
    }

    const panner = ctx.createStereoPanner()
    const panCurve = samplePanCurve(project, clip, window)
    if (curveIsFlat(panCurve)) {
      panner.pan.setValueAtTime(panCurve[0], startAt)
    } else {
      panner.pan.setValueCurveAtTime(panCurve, startAt, playDuration)
    }

    source.connect(gain)
    gain.connect(panner)
    panner.connect(master)
    const offsetInSource = clip.loop
      ? Math.min(sourceBase % buffer.duration, Math.max(0, buffer.duration - 0.01))
      : Math.min(sourceBase, Math.max(0, buffer.duration - 0.01))
    if (!clip.loop && sourceBase >= buffer.duration) continue
    source.start(startAt, offsetInSource, playDuration)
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
