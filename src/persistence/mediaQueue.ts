/**
 * Media write queue — the thing that makes "Guardado" mean something.
 *
 * Before this existed the code did `void persistBlob(id, blob).catch(() => {})` in
 * six places. A quota error there was invisible: the photo stayed in memory, the
 * project JSON referencing it was written, the indicator said "Guardado", and the
 * media was gone on the next reload. That is the single worst failure mode an
 * offline editor can have, so writes now go through one queue that:
 *
 *  - hands the caller a promise it can await ("this photo is on disk"),
 *  - keeps failures in a retryable list instead of swallowing them,
 *  - never drops the in-memory blob, so a failed write is recoverable, and
 *  - lets the save path ask "is everything durable?" before claiming saved.
 *
 * The queue owns durability only. Whether the *project* references a blob is the
 * repository's problem; see `verifyBlobsPersisted`.
 */

import { db } from './database.ts'
import { setBlobPinProvider } from '../media/assetRegistry.ts'
import { useSyncExternalStore } from 'react'

export type MediaWriteKind = 'blob' | 'thumbnail'

export interface FailedWrite {
  id: string
  kind: MediaWriteKind
  /** Human-readable reason, already localised for the UI. */
  reason: string
  quotaExceeded: boolean
}

interface QueueItem {
  id: string
  kind: MediaWriteKind
  blob?: Blob
  dataUrl?: string
  resolve: (ok: boolean) => void
}

const MAX_CONCURRENT = 4

const queue: QueueItem[] = []
const inFlight = new Set<string>()
const failed = new Map<string, FailedWrite>()
/** Blobs kept alive because their write failed — retry needs the bytes. */
const rescued = new Map<string, Blob>()
const rescuedThumbs = new Map<string, string>()

let running = 0
let idleWaiters: (() => void)[] = []

// The blob LRU must never evict bytes whose IndexedDB write is pending or failed —
// in-memory would be the only copy left.
setBlobPinProvider(() => {
  const pinned: string[] = []
  for (const item of queue) if (item.kind === 'blob') pinned.push(item.id)
  for (const id of inFlight) pinned.push(id)
  for (const id of rescued.keys()) pinned.push(id)
  return pinned
})

const listeners = new Set<() => void>()

function notify() {
  listeners.forEach((l) => l())
}

// ------------------------------------------------------------------ status

export interface MediaQueueStatus {
  pending: number
  failed: number
  quotaExceeded: boolean
}

let snapshot: MediaQueueStatus = { pending: 0, failed: 0, quotaExceeded: false }

function refreshSnapshot() {
  const pending = queue.length + inFlight.size
  const quotaExceeded = [...failed.values()].some((f) => f.quotaExceeded)
  if (
    snapshot.pending === pending &&
    snapshot.failed === failed.size &&
    snapshot.quotaExceeded === quotaExceeded
  ) {
    return
  }
  snapshot = { pending, failed: failed.size, quotaExceeded }
  notify()
}

export function mediaQueueStatus(): MediaQueueStatus {
  return snapshot
}

export function useMediaQueueStatus(): MediaQueueStatus {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => {
        listeners.delete(cb)
      }
    },
    () => snapshot,
    () => snapshot,
  )
}

export function failedWrites(): FailedWrite[] {
  return [...failed.values()]
}

/** True when every enqueued write has committed and nothing has failed. */
export function mediaIsDurable(): boolean {
  return queue.length === 0 && inFlight.size === 0 && failed.size === 0
}

// ------------------------------------------------------------------ pumping

function describeError(error: unknown): { reason: string; quotaExceeded: boolean } {
  const name = error instanceof Error ? error.name : ''
  const message = error instanceof Error ? error.message : String(error)
  const quotaExceeded =
    name === 'QuotaExceededError' ||
    name === 'NotEnoughSpaceError' ||
    /quota|space/i.test(message)
  return {
    reason: quotaExceeded
      ? 'No queda espacio en el almacenamiento del navegador.'
      : `Error al guardar medios: ${message || 'desconocido'}`,
    quotaExceeded,
  }
}

async function runItem(item: QueueItem) {
  inFlight.add(item.id)
  refreshSnapshot()
  try {
    if (item.kind === 'blob' && item.blob) {
      await db.blobs.put({
        id: item.id,
        blob: item.blob,
        mime: item.blob.type,
        size: item.blob.size,
      })
      rescued.delete(item.id)
    } else if (item.kind === 'thumbnail' && item.dataUrl) {
      await db.thumbnails.put({ id: item.id, dataUrl: item.dataUrl })
      rescuedThumbs.delete(item.id)
    }
    failed.delete(item.id)
    item.resolve(true)
  } catch (error) {
    const described = describeError(error)
    failed.set(item.id, { id: item.id, kind: item.kind, ...described })
    // Keep the bytes so a retry (or an export) can still reach them.
    if (item.kind === 'blob' && item.blob) rescued.set(item.id, item.blob)
    if (item.kind === 'thumbnail' && item.dataUrl) rescuedThumbs.set(item.id, item.dataUrl)
    item.resolve(false)
  } finally {
    inFlight.delete(item.id)
    running -= 1
    refreshSnapshot()
    pump()
  }
}

function pump() {
  while (running < MAX_CONCURRENT && queue.length > 0) {
    const item = queue.shift()!
    running += 1
    void runItem(item)
  }
  if (queue.length === 0 && inFlight.size === 0) {
    const waiters = idleWaiters
    idleWaiters = []
    waiters.forEach((w) => w())
  }
}

// ------------------------------------------------------------------ public API

/**
 * Queues a media blob for durable storage.
 * Resolves `true` once it is committed, `false` when the write failed (the blob is
 * kept in memory and listed in `failedWrites()` so the user can retry).
 */
export function queueBlob(blobId: string, blob: Blob): Promise<boolean> {
  return new Promise((resolve) => {
    queue.push({ id: blobId, kind: 'blob', blob, resolve })
    refreshSnapshot()
    pump()
  })
}

export function queueThumbnail(key: string, dataUrl: string): Promise<boolean> {
  if (!dataUrl) return Promise.resolve(true)
  return new Promise((resolve) => {
    queue.push({ id: key, kind: 'thumbnail', dataUrl, resolve })
    refreshSnapshot()
    pump()
  })
}

/** Resolves when the queue drains. Does not imply success — check `mediaIsDurable`. */
export function awaitMediaQueue(): Promise<void> {
  if (queue.length === 0 && inFlight.size === 0) return Promise.resolve()
  return new Promise((resolve) => {
    idleWaiters.push(resolve)
  })
}

/** Re-queues everything that failed. Returns true when all of it committed. */
export async function retryFailedWrites(): Promise<boolean> {
  const items = [...failed.values()]
  if (items.length === 0) return true
  const results = await Promise.all(
    items.map((item) => {
      if (item.kind === 'blob') {
        const blob = rescued.get(item.id)
        return blob ? queueBlob(item.id, blob) : Promise.resolve(false)
      }
      const dataUrl = rescuedThumbs.get(item.id)
      return dataUrl ? queueThumbnail(item.id, dataUrl) : Promise.resolve(false)
    }),
  )
  return results.every(Boolean)
}

/** Forgets a failed write — used when the user chooses to drop the missing media. */
export function forgetFailedWrite(id: string) {
  failed.delete(id)
  rescued.delete(id)
  rescuedThumbs.delete(id)
  refreshSnapshot()
}

/** Test seam: clears all queue state. */
export function resetMediaQueue() {
  queue.length = 0
  inFlight.clear()
  failed.clear()
  rescued.clear()
  rescuedThumbs.clear()
  running = 0
  idleWaiters = []
  refreshSnapshot()
}
