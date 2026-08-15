/**
 * IndexedDB schema (Dexie).
 *
 * Everything the user creates lives here, locally: project structure as JSON,
 * original media Blobs untouched, and small thumbnails. Nothing ever leaves the
 * browser. localStorage keeps only tiny preferences and the legacy-migration flag.
 */

import Dexie, { type Table } from 'dexie'

export interface ProjectRow {
  id: string
  name: string
  /** Serialised Project (JSON string) — media referenced by blobId, never inlined. */
  json: string
  createdAt: number
  updatedAt: number
  /** Small cover thumbnail for the projects screen. */
  cover?: string
}

export interface BlobRow {
  id: string
  blob: Blob
  mime: string
  size: number
}

export interface ThumbnailRow {
  id: string
  dataUrl: string
}

export interface SettingRow {
  key: string
  value: unknown
}

class StudioDatabase extends Dexie {
  projects!: Table<ProjectRow, string>
  blobs!: Table<BlobRow, string>
  thumbnails!: Table<ThumbnailRow, string>
  settings!: Table<SettingRow, string>

  constructor() {
    super('stopmotion-studio')
    this.version(1).stores({
      // Only indexed fields are listed; blobs/json are unindexed payload.
      projects: 'id, updatedAt, name',
      blobs: 'id',
      thumbnails: 'id',
      settings: 'key',
    })
  }
}

export const db = new StudioDatabase()

/** True when IndexedDB is genuinely usable (private-mode browsers may refuse). */
export async function databaseAvailable(): Promise<boolean> {
  try {
    await db.open()
    return true
  } catch {
    return false
  }
}

export interface StorageUsage {
  usedBytes: number
  quotaBytes: number
  /** 0..1, or null when the browser will not say. */
  ratio: number | null
}

export async function storageUsage(): Promise<StorageUsage> {
  try {
    const estimate = await navigator.storage?.estimate?.()
    const used = estimate?.usage ?? 0
    const quota = estimate?.quota ?? 0
    return { usedBytes: used, quotaBytes: quota, ratio: quota > 0 ? used / quota : null }
  } catch {
    return { usedBytes: 0, quotaBytes: 0, ratio: null }
  }
}

/** Asks the browser to protect this origin's storage. Must follow a user action. */
export async function requestPersistentStorage(): Promise<boolean> {
  try {
    return (await navigator.storage?.persist?.()) ?? false
  } catch {
    return false
  }
}
