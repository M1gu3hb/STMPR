/**
 * Portable project format ".stmpr" — a zip with a manifest and every media blob.
 *
 * Layout:
 *   manifest.json          format id, version, serialised project, file inventory
 *   blobs/<blobId>         original media bytes, exactly as imported
 *   thumbnails/<key>.txt   thumbnail data URLs (small, regenerable)
 *
 * Import validates the manifest, enforces size limits, rejects path tricks, remints
 * every id to avoid collisions with existing projects, and reports progress.
 */

import {
  BlobReader,
  BlobWriter,
  TextReader,
  TextWriter,
  ZipReader,
  ZipWriter,
  type Entry,
  type FileEntry,
} from '@zip.js/zip.js'
import type { Project } from '../state/types.ts'
import { PROJECT_SCHEMA_VERSION } from '../state/types.ts'
import { blobStore } from '../media/assetRegistry.ts'
import { thumbnailStore } from '../media/thumbnails.ts'
import { uid } from '../state/store.ts'
import {
  migrateProject,
  persistBlob,
  persistThumbnail,
  referencedBlobIds,
} from '../persistence/projectRepository.ts'

const FORMAT = 'stmpr'
const FORMAT_VERSION = 1
/** Hard ceiling for a single imported archive — far beyond any sane project. */
const MAX_ARCHIVE_BYTES = 2 * 1024 * 1024 * 1024
const MAX_BLOB_BYTES = 512 * 1024 * 1024

interface ManifestFile {
  path: string
  size: number
  mime: string
}

interface Manifest {
  format: typeof FORMAT
  version: number
  appSchemaVersion: number
  project: Project
  files: ManifestFile[]
}

export interface StmprProgress {
  phase: 'reading' | 'writing'
  done: number
  total: number
}

export interface StmprHandle<T> {
  promise: Promise<T>
  cancel: () => void
}

// ------------------------------------------------------------------ export

export function exportStmpr(
  project: Project,
  onProgress?: (p: StmprProgress) => void,
): StmprHandle<Blob> {
  let cancelled = false

  const promise = (async () => {
    const writer = new ZipWriter(new BlobWriter('application/zip'))
    const blobIds = [...referencedBlobIds(project)]
    const files: ManifestFile[] = []

    let done = 0
    for (const blobId of blobIds) {
      if (cancelled) throw new Error('Exportación cancelada.')
      const blob = await blobStore.resolve(blobId)
      if (!blob) continue // demo/provider assets have no blobs — that is fine
      const path = `blobs/${blobId}`
      await writer.add(path, new BlobReader(blob))
      files.push({ path, size: blob.size, mime: blob.type })
      done += 1
      onProgress?.({ phase: 'writing', done, total: blobIds.length + 1 })
    }

    // Thumbnails travel too so the media bin is instantly visual after import.
    const thumbKeys = new Set<string>(blobIds)
    for (const asset of project.assets) thumbKeys.add(asset.id)
    for (const key of thumbKeys) {
      const dataUrl = thumbnailStore.get(key)
      if (dataUrl) await writer.add(`thumbnails/${key}.txt`, new TextReader(dataUrl))
    }

    const manifest: Manifest = {
      format: FORMAT,
      version: FORMAT_VERSION,
      appSchemaVersion: PROJECT_SCHEMA_VERSION,
      project,
      files,
    }
    await writer.add('manifest.json', new TextReader(JSON.stringify(manifest, null, 2)))
    onProgress?.({ phase: 'writing', done: blobIds.length + 1, total: blobIds.length + 1 })
    return writer.close()
  })()

  return { promise, cancel: () => (cancelled = true) }
}

// ------------------------------------------------------------------ import

/** Path filter: only the exact folders we wrote, no traversal, no absolutes. */
function safePath(path: string): boolean {
  if (path.includes('..') || path.startsWith('/') || path.includes('\\')) return false
  return path === 'manifest.json' || path.startsWith('blobs/') || path.startsWith('thumbnails/')
}

export function importStmpr(
  file: Blob,
  onProgress?: (p: StmprProgress) => void,
): StmprHandle<Project> {
  let cancelled = false

  const promise = (async () => {
    if (file.size > MAX_ARCHIVE_BYTES) {
      throw new Error('El archivo supera el límite de 2 GB.')
    }

    const reader = new ZipReader(new BlobReader(file))
    let entries: Entry[]
    try {
      entries = await reader.getEntries()
    } catch {
      throw new Error('El archivo no es un proyecto .stmpr válido (no es un zip legible).')
    }

    const files = entries.filter((e): e is FileEntry => !e.directory)
    const manifestEntry = files.find((e) => e.filename === 'manifest.json')
    if (!manifestEntry) {
      throw new Error('El archivo no contiene manifest.json — no es un proyecto .stmpr.')
    }

    let manifest: Manifest
    try {
      manifest = JSON.parse(await manifestEntry.getData(new TextWriter())) as Manifest
    } catch {
      throw new Error('El manifiesto del proyecto está corrupto.')
    }

    if (manifest.format !== FORMAT) throw new Error('Formato de proyecto desconocido.')
    if (manifest.version > FORMAT_VERSION || manifest.appSchemaVersion > PROJECT_SCHEMA_VERSION) {
      throw new Error(
        'Este proyecto fue creado con una versión más nueva de StopMotion Studio. Actualiza la aplicación para abrirlo.',
      )
    }

    const project = migrateProject(manifest.project)
    if (!project) throw new Error('El proyecto dentro del archivo está corrupto.')

    // Remint every id so importing twice (or over an existing project) never collides.
    const blobIdMap = new Map<string, string>()
    const assetIdMap = new Map<string, string>()

    const blobEntries = files.filter((e) => safePath(e.filename) && e.filename.startsWith('blobs/'))

    let done = 0
    for (const entryItem of blobEntries) {
      if (cancelled) throw new Error('Importación cancelada.')
      const oldId = entryItem.filename.slice('blobs/'.length)
      const declared = manifest.files.find((f) => f.path === entryItem.filename)
      if ((entryItem.uncompressedSize ?? 0) > MAX_BLOB_BYTES) {
        throw new Error(`Un archivo interno supera el límite de tamaño (${oldId}).`)
      }
      const blob = await entryItem.getData(new BlobWriter(declared?.mime || 'application/octet-stream'))
      const newId = uid('blob')
      blobIdMap.set(oldId, newId)
      blobStore.put(newId, blob)
      await persistBlob(newId, blob)
      done += 1
      onProgress?.({ phase: 'reading', done, total: blobEntries.length })
    }

    // Thumbnails (best-effort; regenerable).
    for (const entryItem of files) {
      if (!safePath(entryItem.filename) || !entryItem.filename.startsWith('thumbnails/')) continue
      const key = entryItem.filename.slice('thumbnails/'.length).replace(/\.txt$/, '')
      const dataUrl = await entryItem.getData(new TextWriter())
      if (!dataUrl.startsWith('data:image/')) continue
      const mapped = blobIdMap.get(key) ?? key
      thumbnailStore.set(mapped, dataUrl)
      void persistThumbnail(mapped, dataUrl).catch(() => {})
    }

    await reader.close()

    // Rewrite the project with fresh ids.
    const remapped: Project = {
      ...project,
      id: uid('proj'),
      name: project.name,
      createdAt: Date.now(),
      modifiedAt: Date.now(),
      assets: project.assets.map((asset) => {
        const newAssetId = uid('asset')
        assetIdMap.set(asset.id, newAssetId)
        return {
          ...asset,
          // Built-in demo assets keep their well-known ids (providers key on them).
          id: asset.builtIn ? asset.id : newAssetId,
          blobId: asset.blobId ? blobIdMap.get(asset.blobId) ?? asset.blobId : asset.blobId,
          frames: asset.frames?.map((f) => ({
            ...f,
            id: uid('frame'),
            blobId: blobIdMap.get(f.blobId) ?? f.blobId,
          })),
        }
      }),
      clips: project.clips.map((clip) => ({
        ...clip,
        id: uid('clip'),
        assetId: clip.assetId
          ? project.assets.find((a) => a.id === clip.assetId)?.builtIn
            ? clip.assetId
            : assetIdMap.get(clip.assetId) ?? clip.assetId
          : clip.assetId,
      })),
    }

    // Re-key bin thumbnails from old asset ids to the new ones.
    for (const [oldId, newId] of assetIdMap) {
      const t = thumbnailStore.get(oldId)
      if (t) {
        thumbnailStore.set(newId, t)
        void persistThumbnail(newId, t).catch(() => {})
      }
    }

    return remapped
  })()

  return { promise, cancel: () => (cancelled = true) }
}
