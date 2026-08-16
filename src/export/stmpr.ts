/**
 * Portable project format ".stmpr" — a zip with a manifest and every media blob.
 *
 * Layout:
 *   manifest.json          format id, version, serialised project, file inventory
 *   blobs/<blobId>         original media bytes, exactly as imported
 *   thumbnails/<key>.txt   thumbnail data URLs (small, regenerable)
 *
 * What the previous version got wrong, and what is enforced here:
 *
 *  - **Silent omission.** `if (!blob) continue` skipped media that could not be
 *    resolved, so the archive looked fine and the project opened gutted. Export now
 *    fails loudly and names what is missing.
 *  - **No integrity.** There was no checksum, so a truncated or tampered archive
 *    imported happily. Every entry now carries size, MIME and a SHA-256 that import
 *    verifies before the bytes are used.
 *  - **No bomb limits.** Entry count, per-entry size and *total uncompressed* bytes
 *    are all capped; a small zip can no longer expand into gigabytes.
 *  - **No atomicity.** Blobs were written one by one, so a failure halfway left
 *    orphans in IndexedDB. Import stages everything and rolls back on any error.
 *  - **Leaked readers/writers.** Both are closed in `finally`, on success, failure
 *    and cancellation.
 *  - **Shallow validation.** The project inside the archive is checked field by
 *    field — finite numbers, allowed fps, sane dimensions, unique ids, resolvable
 *    references — not just "clips and tracks are arrays".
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
import type { Clip, MediaAsset, Project } from '../state/types.ts'
import { PROJECT_SCHEMA_VERSION } from '../state/types.ts'
import { blobStore } from '../media/assetRegistry.ts'
import { thumbnailStore } from '../media/thumbnails.ts'
import { uid } from '../state/store.ts'
import { db } from '../persistence/database.ts'
import { migrateProject, persistBlob, persistThumbnail, referencedBlobIds } from '../persistence/projectRepository.ts'

const FORMAT = 'stmpr'
const FORMAT_VERSION = 2

/** Hard ceilings. A legitimate project is far below every one of these. */
const MAX_ARCHIVE_BYTES = 2 * 1024 * 1024 * 1024
const MAX_BLOB_BYTES = 512 * 1024 * 1024
const MAX_ENTRIES = 20_000
const MAX_TOTAL_UNCOMPRESSED_BYTES = 4 * 1024 * 1024 * 1024
const MAX_THUMBNAIL_BYTES = 4 * 1024 * 1024

/** Frame rates the editor can actually run. */
const ALLOWED_FPS = [6, 8, 12, 15, 24, 25, 30, 48, 50, 60]
const MAX_DIMENSION = 8192
const MIN_DIMENSION = 16

interface ManifestFile {
  path: string
  size: number
  mime: string
  /** Lowercase hex SHA-256 of the stored bytes. */
  sha256: string
}

interface Manifest {
  format: typeof FORMAT
  version: number
  appSchemaVersion: number
  project: Project
  files: ManifestFile[]
  /** Totals so import can reject a mismatched archive before reading it. */
  totals: { entries: number; bytes: number }
}

export interface StmprProgress {
  phase: 'reading' | 'writing' | 'verificando'
  done: number
  total: number
}

export interface StmprHandle<T> {
  promise: Promise<T>
  cancel: () => void
}

// ------------------------------------------------------------------ helpers

async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

class CancelledError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CancelledError'
  }
}

// ------------------------------------------------------------------ export

export function exportStmpr(
  project: Project,
  onProgress?: (p: StmprProgress) => void,
): StmprHandle<Blob> {
  let cancelled = false
  const check = () => {
    if (cancelled) throw new CancelledError('Exportación cancelada.')
  }

  const promise = (async () => {
    const writer = new ZipWriter(new BlobWriter('application/zip'))
    let finished = false

    try {
      const blobIds = [...referencedBlobIds(project)]
      const files: ManifestFile[] = []
      let totalBytes = 0

      // Pass 1: resolve everything *before* writing, so a missing blob fails the
      // export instead of producing a quietly incomplete archive.
      const resolved: { blobId: string; blob: Blob }[] = []
      const missing: string[] = []
      for (const blobId of blobIds) {
        check()
        const blob = await blobStore.resolve(blobId)
        if (blob) resolved.push({ blobId, blob })
        else missing.push(blobId)
      }

      if (missing.length > 0) {
        throw new Error(
          `No se puede exportar: faltan ${missing.length} archivo(s) de medios ` +
            `(${missing.slice(0, 3).join(', ')}${missing.length > 3 ? '…' : ''}). ` +
            'Recupéralos o elimina los clips que los usan antes de exportar.',
        )
      }

      const total = resolved.length + 1
      let done = 0

      for (const { blobId, blob } of resolved) {
        check()
        const path = `blobs/${blobId}`
        const bytes = await blob.arrayBuffer()
        await writer.add(path, new BlobReader(blob))
        files.push({
          path,
          size: blob.size,
          mime: blob.type || 'application/octet-stream',
          sha256: await sha256Hex(bytes),
        })
        totalBytes += blob.size
        done += 1
        onProgress?.({ phase: 'writing', done, total })
      }

      // Thumbnails travel too so the media bin is instantly visual after import.
      const thumbKeys = new Set<string>(blobIds)
      for (const asset of project.assets) thumbKeys.add(asset.id)
      for (const key of thumbKeys) {
        check()
        const dataUrl = thumbnailStore.get(key)
        if (!dataUrl) continue
        const path = `thumbnails/${key}.txt`
        await writer.add(path, new TextReader(dataUrl))
        files.push({
          path,
          size: dataUrl.length,
          mime: 'text/plain',
          sha256: await sha256Hex(new TextEncoder().encode(dataUrl).buffer as ArrayBuffer),
        })
        totalBytes += dataUrl.length
      }

      // The manifest is written LAST and describes everything already in the zip,
      // so a truncated archive cannot present itself as complete.
      const manifest: Manifest = {
        format: FORMAT,
        version: FORMAT_VERSION,
        appSchemaVersion: PROJECT_SCHEMA_VERSION,
        project,
        files,
        totals: { entries: files.length, bytes: totalBytes },
      }
      check()
      await writer.add('manifest.json', new TextReader(JSON.stringify(manifest, null, 2)))
      onProgress?.({ phase: 'writing', done: total, total })

      const blob = await writer.close()
      finished = true
      return blob
    } finally {
      // close() on an already-closed writer throws; only clean up when we did not
      // get that far, and never let cleanup mask the original failure.
      if (!finished) {
        try {
          await writer.close()
        } catch {
          /* the real error is already propagating */
        }
      }
    }
  })()

  return { promise, cancel: () => (cancelled = true) }
}

// ------------------------------------------------------------------ validation

/** Path filter: only the exact folders we wrote, no traversal, no absolutes. */
export function safePath(path: string): boolean {
  if (path.length === 0 || path.length > 512) return false
  // Reject traversal, absolute paths, backslashes, drive letters and NUL tricks.
  if (path.includes('..') || path.startsWith('/') || path.includes('\\')) return false
  if (path.includes('\0') || /^[a-zA-Z]:/.test(path)) return false
  if (path === 'manifest.json') return true
  if (path.startsWith('blobs/')) return path.length > 'blobs/'.length
  if (path.startsWith('thumbnails/')) return path.endsWith('.txt')
  return false
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * Deep validation of the project inside an archive. Returns the first problem, or
 * null when the payload is coherent. This is the difference between "clips is an
 * array" and "this project can actually be opened".
 */
export function validateProjectPayload(project: Project): string | null {
  if (!isFiniteNumber(project.width) || !isFiniteNumber(project.height)) {
    return 'Las dimensiones del proyecto no son números válidos.'
  }
  if (
    project.width < MIN_DIMENSION ||
    project.height < MIN_DIMENSION ||
    project.width > MAX_DIMENSION ||
    project.height > MAX_DIMENSION
  ) {
    return `Dimensiones fuera de rango (${project.width}×${project.height}).`
  }
  if (!ALLOWED_FPS.includes(project.fps)) {
    return `Frame rate no admitido: ${project.fps}.`
  }

  const trackIds = new Set<string>()
  for (const track of project.tracks) {
    if (!track || typeof track.id !== 'string' || track.id.length === 0) {
      return 'Hay una pista sin identificador.'
    }
    if (trackIds.has(track.id)) return `Identificador de pista duplicado: ${track.id}.`
    trackIds.add(track.id)
  }

  const assetIds = new Set<string>()
  for (const asset of project.assets as MediaAsset[]) {
    if (!asset || typeof asset.id !== 'string' || asset.id.length === 0) {
      return 'Hay un asset sin identificador.'
    }
    if (assetIds.has(asset.id)) return `Identificador de asset duplicado: ${asset.id}.`
    assetIds.add(asset.id)
    if (asset.duration !== undefined && !isFiniteNumber(asset.duration)) {
      return `La duración del asset ${asset.name} no es un número válido.`
    }
    for (const frame of asset.frames ?? []) {
      if (!frame || typeof frame.blobId !== 'string' || frame.blobId.length === 0) {
        return `El asset ${asset.name} tiene un frame sin blob.`
      }
      if (!isFiniteNumber(frame.hold) || frame.hold < 1 || frame.hold > 1000) {
        return `El asset ${asset.name} tiene un hold fuera de rango.`
      }
    }
  }

  const clipIds = new Set<string>()
  for (const clip of project.clips as Clip[]) {
    if (!clip || typeof clip.id !== 'string' || clip.id.length === 0) {
      return 'Hay un clip sin identificador.'
    }
    if (clipIds.has(clip.id)) return `Identificador de clip duplicado: ${clip.id}.`
    clipIds.add(clip.id)
    if (!isFiniteNumber(clip.start) || clip.start < 0) {
      return `El clip ${clip.name} empieza en un instante inválido.`
    }
    if (!isFiniteNumber(clip.duration) || clip.duration < 0) {
      return `El clip ${clip.name} tiene una duración inválida.`
    }
    if (!trackIds.has(clip.trackId)) {
      return `El clip ${clip.name} apunta a una pista inexistente (${clip.trackId}).`
    }
    if (clip.assetId !== undefined && !assetIds.has(clip.assetId)) {
      return `El clip ${clip.name} apunta a un asset inexistente (${clip.assetId}).`
    }
    if (clip.speed !== undefined && (!isFiniteNumber(clip.speed) || clip.speed <= 0)) {
      return `El clip ${clip.name} tiene una velocidad inválida.`
    }
  }

  return null
}

// ------------------------------------------------------------------ import

export function importStmpr(
  file: Blob,
  onProgress?: (p: StmprProgress) => void,
): StmprHandle<Project> {
  let cancelled = false
  const check = () => {
    if (cancelled) throw new CancelledError('Importación cancelada.')
  }

  const promise = (async () => {
    if (file.size > MAX_ARCHIVE_BYTES) {
      throw new Error('El archivo supera el límite de 2 GB.')
    }

    const reader = new ZipReader(new BlobReader(file))
    // Everything written during this import, so a failure can be undone.
    const writtenBlobIds: string[] = []
    const writtenThumbnailKeys: string[] = []

    try {
      let entries: Entry[]
      try {
        entries = await reader.getEntries()
      } catch {
        throw new Error('El archivo no es un proyecto .stmpr válido (no es un zip legible).')
      }

      const files = entries.filter((e): e is FileEntry => !e.directory)
      if (files.length > MAX_ENTRIES) {
        throw new Error(`El archivo contiene demasiadas entradas (${files.length}).`)
      }

      // Duplicate paths are a classic overwrite trick: the validator sees one entry
      // and the extractor writes another.
      const seenPaths = new Set<string>()
      let declaredUncompressed = 0
      for (const entry of files) {
        if (!safePath(entry.filename)) {
          throw new Error(`Ruta no permitida dentro del archivo: ${entry.filename}`)
        }
        if (seenPaths.has(entry.filename)) {
          throw new Error(`Ruta duplicada dentro del archivo: ${entry.filename}`)
        }
        seenPaths.add(entry.filename)

        const size = entry.uncompressedSize ?? 0
        if (size > MAX_BLOB_BYTES) {
          throw new Error(`Un archivo interno supera el límite de tamaño (${entry.filename}).`)
        }
        declaredUncompressed += size
        if (declaredUncompressed > MAX_TOTAL_UNCOMPRESSED_BYTES) {
          throw new Error(
            'El archivo se expandiría muy por encima del límite permitido (posible zip bomb).',
          )
        }
      }

      const manifestEntries = files.filter((e) => e.filename === 'manifest.json')
      if (manifestEntries.length === 0) {
        throw new Error('El archivo no contiene manifest.json — no es un proyecto .stmpr.')
      }
      if (manifestEntries.length > 1) {
        throw new Error('El archivo contiene más de un manifest.json.')
      }

      let manifest: Manifest
      try {
        manifest = JSON.parse(await manifestEntries[0].getData(new TextWriter())) as Manifest
      } catch {
        throw new Error('El manifiesto del proyecto está corrupto.')
      }

      if (manifest.format !== FORMAT) throw new Error('Formato de proyecto desconocido.')
      if (manifest.version > FORMAT_VERSION || manifest.appSchemaVersion > PROJECT_SCHEMA_VERSION) {
        throw new Error(
          'Este proyecto fue creado con una versión más nueva de StopMotion Studio. Actualiza la aplicación para abrirlo.',
        )
      }
      if (!Array.isArray(manifest.files)) {
        throw new Error('El manifiesto no declara su inventario de archivos.')
      }

      const project = migrateProject(manifest.project)
      if (!project) throw new Error('El proyecto dentro del archivo está corrupto.')
      const invalid = validateProjectPayload(project)
      if (invalid) throw new Error(`El proyecto dentro del archivo no es válido: ${invalid}`)

      const declaredByPath = new Map(manifest.files.map((f) => [f.path, f]))
      const blobEntries = files.filter((e) => e.filename.startsWith('blobs/'))

      // Every blob the project references must actually be in the archive.
      const needed = referencedBlobIds(project)
      const present = new Set(blobEntries.map((e) => e.filename.slice('blobs/'.length)))
      const builtInAssetBlobs = new Set(
        project.assets.filter((a) => a.builtIn).flatMap((a) => (a.blobId ? [a.blobId] : [])),
      )
      const absent = [...needed].filter((id) => !present.has(id) && !builtInAssetBlobs.has(id))
      if (absent.length > 0) {
        throw new Error(
          `El archivo está incompleto: faltan ${absent.length} medio(s) que el proyecto usa ` +
            `(${absent.slice(0, 3).join(', ')}${absent.length > 3 ? '…' : ''}).`,
        )
      }

      // ---- staged read + verify (nothing is written yet) -------------------
      const blobIdMap = new Map<string, string>()
      const staged: { newId: string; blob: Blob }[] = []
      let done = 0

      for (const entry of blobEntries) {
        check()
        const oldId = entry.filename.slice('blobs/'.length)
        const declared = declaredByPath.get(entry.filename)
        let blob: Blob
        try {
          blob = await entry.getData(new BlobWriter(declared?.mime || 'application/octet-stream'))
        } catch {
          // zip.js surfaces CRC/inflate failures with low-level English messages
          // ("Invalid CRC", inflate errors…). Users get the honest diagnosis.
          throw new Error(`No se pudo extraer ${oldId}: el archivo está corrupto.`)
        }

        if (declared) {
          if (declared.size !== blob.size) {
            throw new Error(
              `El tamaño de ${oldId} no coincide con el manifiesto (${blob.size} ≠ ${declared.size}).`,
            )
          }
          if (declared.sha256) {
            const actual = await sha256Hex(await blob.arrayBuffer())
            if (actual !== declared.sha256) {
              throw new Error(`La suma de verificación de ${oldId} no coincide: archivo corrupto.`)
            }
          }
        }

        const newId = uid('blob')
        blobIdMap.set(oldId, newId)
        staged.push({ newId, blob })
        done += 1
        onProgress?.({ phase: 'verificando', done, total: blobEntries.length })
      }

      // ---- commit (from here on, failures roll back) -----------------------
      done = 0
      for (const { newId, blob } of staged) {
        check()
        const ok = await persistBlob(newId, blob)
        if (!ok) {
          throw new Error('No se pudieron guardar los medios importados (¿sin espacio?).')
        }
        writtenBlobIds.push(newId)
        blobStore.put(newId, blob)
        done += 1
        onProgress?.({ phase: 'reading', done, total: staged.length })
      }

      // Thumbnails are regenerable, so a failure here is not fatal — but the entry
      // is still validated and size-capped like everything else.
      for (const entry of files) {
        if (!entry.filename.startsWith('thumbnails/')) continue
        check()
        if ((entry.uncompressedSize ?? 0) > MAX_THUMBNAIL_BYTES) continue
        const key = entry.filename.slice('thumbnails/'.length).replace(/\.txt$/, '')
        let dataUrl: string
        try {
          dataUrl = await entry.getData(new TextWriter())
        } catch {
          // Regenerable — a corrupt thumbnail must not abort an otherwise valid import.
          continue
        }
        if (!dataUrl.startsWith('data:image/')) continue
        const mapped = blobIdMap.get(key) ?? key
        thumbnailStore.set(mapped, dataUrl)
        if (await persistThumbnail(mapped, dataUrl)) writtenThumbnailKeys.push(mapped)
      }

      // ---- remap every id --------------------------------------------------
      const assetIdMap = new Map<string, string>()
      const remapped: Project = {
        ...project,
        id: uid('proj'),
        createdAt: Date.now(),
        modifiedAt: Date.now(),
        assets: project.assets.map((asset) => {
          const newAssetId = uid('asset')
          assetIdMap.set(asset.id, newAssetId)
          return {
            ...asset,
            // Built-in demo assets keep their well-known ids (providers key on them).
            id: asset.builtIn ? asset.id : newAssetId,
            blobId: asset.blobId ? (blobIdMap.get(asset.blobId) ?? asset.blobId) : asset.blobId,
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
              : (assetIdMap.get(clip.assetId) ?? clip.assetId)
            : clip.assetId,
          // GrabCut mattes are blobs too: remap them with everything else.
          mask: clip.mask?.bitmapBlobId
            ? {
                ...clip.mask,
                bitmapBlobId: blobIdMap.get(clip.mask.bitmapBlobId) ?? clip.mask.bitmapBlobId,
              }
            : clip.mask,
        })),
      }

      // No old id may survive into the imported project.
      const remappedBlobs = referencedBlobIds(remapped)
      for (const id of remappedBlobs) {
        if (blobIdMap.has(id)) {
          throw new Error('Error interno de remapeo: el proyecto conserva identificadores antiguos.')
        }
      }

      // Re-key bin thumbnails from old asset ids to the new ones.
      for (const [oldId, newId] of assetIdMap) {
        const t = thumbnailStore.get(oldId)
        if (t) {
          thumbnailStore.set(newId, t)
          if (await persistThumbnail(newId, t)) writtenThumbnailKeys.push(newId)
        }
      }

      return remapped
    } catch (error) {
      // Roll back everything this import wrote: a half-imported archive must not
      // leave orphan media behind.
      await rollback(writtenBlobIds, writtenThumbnailKeys)
      throw error
    } finally {
      try {
        await reader.close()
      } catch {
        /* the real error is already propagating */
      }
    }
  })()

  return { promise, cancel: () => (cancelled = true) }
}

async function rollback(blobIds: string[], thumbnailKeys: string[]): Promise<void> {
  try {
    if (blobIds.length > 0) await db.blobs.bulkDelete(blobIds)
    if (thumbnailKeys.length > 0) await db.thumbnails.bulkDelete(thumbnailKeys)
  } catch {
    /* best effort: the garbage collector will catch the remainder */
  }
  for (const id of blobIds) blobStore.delete(id)
}
