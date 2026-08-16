/**
 * Project persistence: save, load, restore, autosave.
 *
 * The contract with the UI is honesty — the "Guardado" indicator only says saved
 * after the transaction committed, and a project only loads when its media can
 * actually be restored (blobs present in IndexedDB, or built-in demo assets).
 */

import { useSyncExternalStore } from 'react'
import type { MediaAsset, MissingMedia, Project } from '../state/types.ts'
import { PROJECT_SCHEMA_VERSION } from '../state/types.ts'
import { db, type ProjectRow } from './database.ts'
import { assetRegistry, blobStore, computePeaks } from '../media/assetRegistry.ts'
import { thumbnailStore } from '../media/thumbnails.ts'
import { setMaskBlobResolver } from '../ai-tools/maskRenderer.ts'
import { registerDemoAssets } from '../demo/demoProject.ts'
import { getAudioContext } from '../audio/engine.ts'
import {
  embeddedAudioKey,
  ensureEmbeddedAudio,
  registerVideoDecoder,
} from '../media/videoDecoder.ts'
import {
  awaitMediaQueue,
  mediaIsDurable,
  mediaQueueStatus,
  queueBlob,
  queueThumbnail,
} from './mediaQueue.ts'

// ------------------------------------------------------------------ resolvers

let resolversInstalled = false

/** Wire the runtime stores to IndexedDB so cache misses fall back to disk. */
export function installResolvers() {
  if (resolversInstalled) return
  resolversInstalled = true

  blobStore.setResolver(async (blobId) => {
    try {
      const row = await db.blobs.get(blobId)
      return row?.blob ?? null
    } catch {
      return null
    }
  })

  thumbnailStore.setResolver(async (key) => {
    try {
      const row = await db.thumbnails.get(key)
      return row?.dataUrl ?? null
    } catch {
      return null
    }
  })

  // GrabCut mattes are blobs like any other medium; the mask renderer resolves
  // them through the same store.
  setMaskBlobResolver((blobId) => blobStore.resolve(blobId))
}

// ------------------------------------------------------------------ blobs

/**
 * Durably stores a media blob. Resolves `true` once IndexedDB has committed it.
 * Callers that must not report success early (import, capture) await this.
 */
export function persistBlob(blobId: string, blob: Blob): Promise<boolean> {
  return queueBlob(blobId, blob)
}

export function persistThumbnail(key: string, dataUrl: string): Promise<boolean> {
  return queueThumbnail(key, dataUrl)
}

/** Every blob id a project's media references, including GrabCut mattes. */
export function referencedBlobIds(project: Project): Set<string> {
  const ids = new Set<string>()
  for (const asset of project.assets) {
    if (asset.blobId) ids.add(asset.blobId)
    for (const frame of asset.frames ?? []) ids.add(frame.blobId)
  }
  for (const clip of project.clips) {
    if (clip.mask?.bitmapBlobId) ids.add(clip.mask.bitmapBlobId)
  }
  return ids
}

/**
 * Extra blob ids that must survive garbage collection even though no *stored*
 * project references them. Installed by the app so the collector can see the
 * project currently open in memory and every state still reachable through undo.
 */
let liveBlobProvider: (() => Iterable<string>) | null = null

export function setLiveBlobProvider(provider: (() => Iterable<string>) | null) {
  liveBlobProvider = provider
}

/**
 * Deletes blobs/thumbnails no longer referenced by anything that can still reach
 * them: stored projects, the project open in memory, pending writes and the undo
 * history. The previous version consulted only `db.projects`, so deleting the open
 * project wiped the media that project was still using.
 */
export async function garbageCollectBlobs(): Promise<number> {
  const rows = await db.projects.toArray()
  const alive = new Set<string>()
  for (const row of rows) {
    const project = parseProjectRow(row.json)
    if (!project) continue
    referencedBlobIds(project).forEach((id) => alive.add(id))
  }
  if (liveBlobProvider) {
    for (const id of liveBlobProvider()) alive.add(id)
  }

  const allBlobIds = await db.blobs.toCollection().primaryKeys()
  const dead = allBlobIds.filter((id) => !alive.has(id))
  if (dead.length > 0) {
    await db.blobs.bulkDelete(dead)
    await db.thumbnails.bulkDelete(dead)
  }
  return dead.length
}

// ------------------------------------------------------------------ integrity

export type { MissingMedia }

/**
 * Checks that **every** blob a project references is actually in IndexedDB.
 * The old check looked at `frames[0]` only, so a sequence missing its third photo
 * opened as if it were intact and rendered black.
 */
export async function verifyProjectBlobs(project: Project): Promise<MissingMedia[]> {
  const missing: MissingMedia[] = []
  const seen = new Map<string, boolean>()

  const present = async (blobId: string): Promise<boolean> => {
    const cached = seen.get(blobId)
    if (cached !== undefined) return cached
    let ok = blobStore.has(blobId)
    if (!ok) {
      try {
        ok = (await db.blobs.get(blobId)) !== undefined
      } catch {
        ok = false
      }
    }
    seen.set(blobId, ok)
    return ok
  }

  for (const asset of project.assets) {
    if (asset.builtIn) continue
    if (asset.blobId && !(await present(asset.blobId))) {
      missing.push({
        blobId: asset.blobId,
        assetId: asset.id,
        assetName: asset.name,
        frameIndex: -1,
      })
    }
    const frames = asset.frames ?? []
    for (let i = 0; i < frames.length; i++) {
      if (!(await present(frames[i].blobId))) {
        missing.push({
          blobId: frames[i].blobId,
          assetId: asset.id,
          assetName: asset.name,
          frameIndex: i,
        })
      }
    }
  }
  return missing
}

/** One-line summary for toasts: "Secuencia (5 frames) — foto 3 (blob_x)". */
export function describeMissingMedia(missing: MissingMedia): string {
  return missing.frameIndex >= 0
    ? `${missing.assetName} — foto ${missing.frameIndex + 1} (${missing.blobId})`
    : `${missing.assetName} (${missing.blobId})`
}

// ------------------------------------------------------------------ save / load

export async function saveProjectToDb(project: Project, cover?: string): Promise<void> {
  const row: ProjectRow = {
    id: project.id,
    name: project.name,
    json: JSON.stringify({ ...project, modifiedAt: Date.now() }),
    createdAt: project.createdAt,
    updatedAt: Date.now(),
    ...(cover !== undefined ? { cover } : {}),
  }
  const existing = await db.projects.get(project.id)
  if (existing && cover === undefined) row.cover = existing.cover
  await db.projects.put(row)
}

export interface ProjectSummary {
  id: string
  name: string
  updatedAt: number
  cover?: string
}

export async function listProjects(): Promise<ProjectSummary[]> {
  const rows = await db.projects.orderBy('updatedAt').reverse().toArray()
  return rows.map((r) => ({ id: r.id, name: r.name, updatedAt: r.updatedAt, cover: r.cover }))
}

export async function deleteProjectFromDb(id: string): Promise<void> {
  await db.projects.delete(id)
  await garbageCollectBlobs()
}

/**
 * Parses and migrates a stored project row. Returns null when the payload is
 * corrupt or from a future schema we cannot understand.
 */
export function parseProjectRow(json: string): Project | null {
  let raw: unknown
  try {
    raw = JSON.parse(json)
  } catch {
    return null
  }
  return migrateProject(raw)
}

/** Brings any historical project shape up to the current schema, or rejects it. */
export function migrateProject(raw: unknown): Project | null {
  if (!raw || typeof raw !== 'object') return null
  const p = raw as Partial<Project> & { clips?: unknown; tracks?: unknown; markers?: unknown }
  if (!Array.isArray(p.clips) || !Array.isArray(p.tracks)) return null

  const version = typeof p.schemaVersion === 'number' ? p.schemaVersion : 1
  if (version > PROJECT_SCHEMA_VERSION) return null

  // v1 → v2: no id/assets/timestamps; assets lived outside the project.
  // v2 → v3: markers and the in/out work area are new and default to absent.
  const migrated: Project = {
    id: typeof p.id === 'string' ? p.id : `proj_${Math.random().toString(36).slice(2, 10)}`,
    schemaVersion: PROJECT_SCHEMA_VERSION,
    name: typeof p.name === 'string' ? p.name : 'Proyecto',
    width: typeof p.width === 'number' ? p.width : 1280,
    height: typeof p.height === 'number' ? p.height : 720,
    fps: typeof p.fps === 'number' ? p.fps : 12,
    tracks: p.tracks as Project['tracks'],
    clips: p.clips as Project['clips'],
    assets: Array.isArray(p.assets) ? (p.assets as MediaAsset[]) : [],
    markers: Array.isArray(p.markers) ? (p.markers as Project['markers']) : undefined,
    inPoint: typeof p.inPoint === 'number' && Number.isFinite(p.inPoint) ? p.inPoint : undefined,
    outPoint:
      typeof p.outPoint === 'number' && Number.isFinite(p.outPoint) ? p.outPoint : undefined,
    createdAt: typeof p.createdAt === 'number' ? p.createdAt : Date.now(),
    modifiedAt: typeof p.modifiedAt === 'number' ? p.modifiedAt : Date.now(),
  }
  return migrated
}

export interface RestoreReport {
  ok: boolean
  missingAssets: string[]
  /** Exact blob ids and frame positions that could not be recovered. */
  missing: MissingMedia[]
}

/**
 * Rebuilds runtime state for a loaded project: demo providers, video decoders,
 * <video> elements and AudioBuffers from stored blobs. Sequence frames decode
 * lazily via the resolver.
 *
 * Integrity is checked over **every** referenced blob, not just the first frame of
 * each sequence, and the report names the exact photos that are gone.
 */
export async function restoreProjectRuntime(project: Project): Promise<RestoreReport> {
  installResolvers()
  registerDemoAssets()

  const missing = await verifyProjectBlobs(project)
  const missingBlobIds = new Set(missing.map((m) => m.blobId))
  const missingAssets = [...new Set(missing.map((m) => m.assetName))]

  for (const asset of project.assets) {
    if (asset.builtIn) continue

    if (asset.kind === 'video' && asset.blobId && !missingBlobIds.has(asset.blobId)) {
      if (assetRegistry.getVideo(asset.id)) continue
      const blob = await blobStore.resolve(asset.blobId)
      if (!blob) continue

      // The random-access decoder is the real playback path; the <video> element
      // stays as a warm-up fallback for the first paint.
      const decoder = registerVideoDecoder(asset.id, blob)
      if (asset.hasEmbeddedAudio) {
        // Restore the container's own audio too, or a reloaded project would come
        // back silent while the UI still showed the toggle as enabled.
        void decoder.init().then(async () => {
          try {
            const buffer = await ensureEmbeddedAudio(asset.id, getAudioContext())
            if (buffer) {
              assetRegistry.setAudio(embeddedAudioKey(asset.id), buffer, computePeaks(buffer))
            }
          } catch {
            /* the clip simply stays silent; the toggle reflects the file, not this */
          }
        })
      }

      const url = URL.createObjectURL(blob)
      const video = document.createElement('video')
      video.src = url
      video.muted = true
      video.playsInline = true
      video.preload = 'auto'
      await new Promise<void>((resolve) => {
        const done = () => resolve()
        video.addEventListener('loadeddata', done, { once: true })
        video.addEventListener('error', done, { once: true })
        setTimeout(done, 8000)
      })
      assetRegistry.setVideo(asset.id, video, url)
    }

    if (asset.kind === 'audio' && asset.blobId && !missingBlobIds.has(asset.blobId)) {
      if (assetRegistry.getAudio(asset.id)) continue
      const blob = await blobStore.resolve(asset.blobId)
      if (!blob) continue
      try {
        const buffer = await getAudioContext().decodeAudioData(await blob.arrayBuffer())
        assetRegistry.setAudio(asset.id, buffer, computePeaks(buffer))
      } catch {
        missing.push({
          blobId: asset.blobId,
          assetId: asset.id,
          assetName: asset.name,
          frameIndex: -1,
        })
        if (!missingAssets.includes(asset.name)) missingAssets.push(asset.name)
      }
    }
  }

  return { ok: missing.length === 0, missingAssets, missing }
}

// ------------------------------------------------------------------ autosave

/**
 * `saved` is the only status that promises durability, and it is only reached when
 * the project JSON **and** every blob it references are committed.
 *
 *  - `pending-media` — the JSON is written but blobs are still being flushed.
 *  - `media-error`   — a media write failed (usually quota). The bytes are still in
 *                      memory and retryable; the project is NOT safe to lose.
 *  - `error`         — the project row itself could not be written.
 */
export type SaveStatus =
  | 'idle'
  | 'unsaved'
  | 'saving'
  | 'saved'
  | 'error'
  | 'pending-media'
  | 'media-error'

let saveStatus: SaveStatus = 'idle'
const statusListeners = new Set<() => void>()

function setStatus(next: SaveStatus) {
  if (saveStatus === next) return
  saveStatus = next
  statusListeners.forEach((l) => l())
}

export function currentSaveStatus(): SaveStatus {
  return saveStatus
}

export function useSaveStatus(): SaveStatus {
  return useSyncExternalStore(
    (cb) => {
      statusListeners.add(cb)
      return () => statusListeners.delete(cb)
    },
    () => saveStatus,
    () => 'idle' as const,
  )
}

let saveTimer: ReturnType<typeof setTimeout> | null = null
let savingNow: Promise<boolean> | null = null

/**
 * Debounced autosave — call on every project change.
 *
 * The status flips to `unsaved` *immediately*, before the debounce. Without that,
 * the indicator kept showing the previous "Guardado" while unwritten edits piled
 * up, which is precisely the lie this pass is removing (and what made the
 * persistence E2E flaky: it saw a stale "Guardado" and reloaded early).
 */
export function scheduleAutosave(getProject: () => Project, delayMs = 900) {
  setStatus('unsaved')
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = null
    void flushSave(getProject())
  }, delayMs)
}

/**
 * Writes the project and reports honestly.
 *
 * Order matters: media first, then the JSON that points at it. A project row that
 * references a blob which never landed is exactly the corruption we are preventing,
 * so the referenced-blob check runs before the row is written and, when it fails,
 * the status says so instead of saying "Guardado".
 */
export async function flushSave(project: Project): Promise<boolean> {
  // Serialise concurrent flushes; last writer wins.
  while (savingNow) await savingNow

  const task = (async (): Promise<boolean> => {
    setStatus('saving')

    // 1. Wait for every queued media write to reach IndexedDB.
    if (mediaQueueStatus().pending > 0) setStatus('pending-media')
    await awaitMediaQueue()

    // 2. A failed media write means the project is not durable. Say so.
    if (!mediaIsDurable()) {
      setStatus('media-error')
      return false
    }

    // 3. Verify the project only references blobs that actually exist.
    const missing = await verifyProjectBlobs(project)
    if (missing.length > 0) {
      setStatus('media-error')
      return false
    }

    // 4. Only now is it safe to write the row.
    try {
      setStatus('saving')
      await saveProjectToDb(project)
      setStatus('saved')
      return true
    } catch {
      setStatus('error')
      return false
    }
  })()

  savingNow = task
  const ok = await task
  savingNow = null
  return ok
}

// ------------------------------------------------------------------ legacy migration

const LEGACY_KEY = 'sms.project.v1'

/**
 * One-shot migration of the old localStorage save. Imported media could never be
 * recovered from that format (it stored JSON only), so only projects that reference
 * exclusively built-in assets survive; anything else is discarded honestly.
 */
export async function migrateLegacyLocalStorage(): Promise<Project | null> {
  let raw: string | null
  try {
    raw = localStorage.getItem(LEGACY_KEY)
  } catch {
    return null
  }
  if (!raw) return null

  try {
    localStorage.removeItem(LEGACY_KEY)
  } catch {
    /* ignore */
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  const project = migrateProject(parsed)
  if (!project) return null

  const demoAssets = registerDemoAssets()
  const builtinIds = new Set(demoAssets.map((a) => a.id))
  const referencesUnknown = project.clips.some(
    (c) => c.assetId && !builtinIds.has(c.assetId),
  )
  if (referencesUnknown) return null

  project.assets = demoAssets
  project.name = `${project.name} (migrado)`
  await saveProjectToDb(project)
  return project
}
