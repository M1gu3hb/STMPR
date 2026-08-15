/**
 * Project persistence: save, load, restore, autosave.
 *
 * The contract with the UI is honesty — the "Guardado" indicator only says saved
 * after the transaction committed, and a project only loads when its media can
 * actually be restored (blobs present in IndexedDB, or built-in demo assets).
 */

import { useSyncExternalStore } from 'react'
import type { MediaAsset, Project } from '../state/types.ts'
import { PROJECT_SCHEMA_VERSION } from '../state/types.ts'
import { db, type ProjectRow } from './database.ts'
import { assetRegistry, blobStore, computePeaks } from '../media/assetRegistry.ts'
import { thumbnailStore } from '../media/thumbnails.ts'
import { registerDemoAssets } from '../demo/demoProject.ts'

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
}

// ------------------------------------------------------------------ blobs

export async function persistBlob(blobId: string, blob: Blob): Promise<void> {
  await db.blobs.put({ id: blobId, blob, mime: blob.type, size: blob.size })
}

export async function persistThumbnail(key: string, dataUrl: string): Promise<void> {
  if (!dataUrl) return
  await db.thumbnails.put({ id: key, dataUrl })
}

/** Every blob id a project's media references. */
export function referencedBlobIds(project: Project): Set<string> {
  const ids = new Set<string>()
  for (const asset of project.assets) {
    if (asset.blobId) ids.add(asset.blobId)
    for (const frame of asset.frames ?? []) ids.add(frame.blobId)
  }
  return ids
}

/** Deletes blobs/thumbnails no longer referenced by any stored project. */
export async function garbageCollectBlobs(): Promise<number> {
  const rows = await db.projects.toArray()
  const alive = new Set<string>()
  for (const row of rows) {
    try {
      const project = JSON.parse(row.json) as Project
      referencedBlobIds(project).forEach((id) => alive.add(id))
    } catch {
      continue
    }
  }
  const allBlobIds = await db.blobs.toCollection().primaryKeys()
  const dead = allBlobIds.filter((id) => !alive.has(id))
  if (dead.length > 0) {
    await db.blobs.bulkDelete(dead)
    await db.thumbnails.bulkDelete(dead)
  }
  return dead.length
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
  const p = raw as Partial<Project> & { clips?: unknown; tracks?: unknown }
  if (!Array.isArray(p.clips) || !Array.isArray(p.tracks)) return null

  const version = typeof p.schemaVersion === 'number' ? p.schemaVersion : 1
  if (version > PROJECT_SCHEMA_VERSION) return null

  // v1 → v2: no id/assets/timestamps; assets lived outside the project.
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
    createdAt: typeof p.createdAt === 'number' ? p.createdAt : Date.now(),
    modifiedAt: typeof p.modifiedAt === 'number' ? p.modifiedAt : Date.now(),
  }
  return migrated
}

export interface RestoreReport {
  ok: boolean
  missingAssets: string[]
}

/**
 * Rebuilds runtime state for a loaded project: demo providers, <video> elements and
 * AudioBuffers from stored blobs. Sequence frames decode lazily via the resolver, so
 * they need no upfront work. Reports assets whose media could not be recovered.
 */
export async function restoreProjectRuntime(project: Project): Promise<RestoreReport> {
  installResolvers()
  registerDemoAssets()
  const missing: string[] = []

  for (const asset of project.assets) {
    if (asset.builtIn) continue

    if (asset.kind === 'video' && asset.blobId) {
      if (assetRegistry.getVideo(asset.id)) continue
      const blob = await blobStore.resolve(asset.blobId)
      if (!blob) {
        missing.push(asset.name)
        continue
      }
      const url = URL.createObjectURL(blob)
      const video = document.createElement('video')
      video.src = url
      video.muted = true
      video.playsInline = true
      video.preload = 'auto'
      await new Promise<void>((resolve) => {
        video.addEventListener('loadeddata', () => resolve(), { once: true })
        video.addEventListener('error', () => resolve(), { once: true })
        setTimeout(resolve, 8000)
      })
      assetRegistry.setVideo(asset.id, video, url)
    }

    if (asset.kind === 'audio' && asset.blobId) {
      if (assetRegistry.getAudio(asset.id)) continue
      const blob = await blobStore.resolve(asset.blobId)
      if (!blob) {
        missing.push(asset.name)
        continue
      }
      try {
        const { getAudioContext } = await import('../audio/engine.ts')
        const buffer = await getAudioContext().decodeAudioData(await blob.arrayBuffer())
        assetRegistry.setAudio(asset.id, buffer, computePeaks(buffer))
      } catch {
        missing.push(asset.name)
      }
    }

    if (asset.kind === 'sequence' || asset.kind === 'image') {
      // Verify the first blob exists so a gutted project is detected at load time
      // instead of rendering black frames later.
      const first = asset.frames?.[0]?.blobId
      if (first) {
        const blob = await blobStore.resolve(first)
        if (!blob) missing.push(asset.name)
      }
    }
  }

  return { ok: missing.length === 0, missingAssets: missing }
}

// ------------------------------------------------------------------ autosave

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'error'

let saveStatus: SaveStatus = 'idle'
const statusListeners = new Set<() => void>()

function setStatus(next: SaveStatus) {
  saveStatus = next
  statusListeners.forEach((l) => l())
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
let savingNow: Promise<void> | null = null

/** Debounced autosave — call on every project change. */
export function scheduleAutosave(getProject: () => Project, delayMs = 900) {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = null
    void flushSave(getProject())
  }, delayMs)
}

export async function flushSave(project: Project): Promise<boolean> {
  // Serialise concurrent flushes; last writer wins.
  while (savingNow) await savingNow
  setStatus('saving')
  const task = saveProjectToDb(project)
    .then(() => setStatus('saved'))
    .catch(() => setStatus('error'))
  savingNow = task.then(() => undefined)
  await task
  savingNow = null
  return saveStatus === 'saved'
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
