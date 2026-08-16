/**
 * `.stmpr` archives: real roundtrip and real rejection.
 *
 * The archive is produced by the app, downloaded, and fed back through the actual
 * file input — no hand-built fixtures.
 */

import { expect, test } from '@playwright/test'
import { makeFrameFiles, openEditor } from './helpers'

test.describe.configure({ mode: 'serial' })

async function importPhotos(page: import('@playwright/test').Page, count: number) {
  await page.getByRole('button', { name: 'Nuevo proyecto' }).click()
  const files = await makeFrameFiles(page, count)
  await page.locator('input[type="file"][accept="image/*"]').first().setInputFiles(files)
  await expect(page.getByText(`Secuencia (${count} frames)`)).toBeVisible({ timeout: 20_000 })
  await page.getByTitle(new RegExp(`^Secuencia \\(${count} frames\\) — doble clic`)).dblclick()
  await expect(page.getByText('Guardado', { exact: true })).toBeVisible({ timeout: 15_000 })
}

async function exportArchive(page: import('@playwright/test').Page): Promise<Buffer> {
  await page.getByRole('button', { name: 'Proyectos' }).click()
  const downloadPromise = page.waitForEvent('download', { timeout: 60_000 })
  await page.getByRole('button', { name: /Exportar \.stmpr/ }).click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toMatch(/\.stmpr$/)
  const { readFileSync } = await import('node:fs')
  return readFileSync((await download.path())!)
}

function projectSummary(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const p = window.__stmprStore.getState().project
    return {
      id: p.id,
      name: p.name,
      assets: p.assets.map((a) => ({ name: a.name, frames: a.frames?.length ?? 0 })),
      clips: p.clips.length,
      blobIds: p.assets.flatMap((a) => (a.frames ?? []).map((f) => f.blobId)),
    }
  })
}

test('roundtrip .stmpr: exportar e importar conserva medios y remapea los ids', async ({ page }) => {
  test.slow()
  await openEditor(page)
  await importPhotos(page, 6)

  const before = await projectSummary(page)
  expect(before.assets[0].frames).toBe(6)

  const archive = await exportArchive(page)
  expect(archive.length).toBeGreaterThan(1000)

  // Reimportar en la misma sesión: el proyecto debe entrar como copia nueva.
  await page.locator('input[type="file"][accept=".stmpr,application/zip"]').setInputFiles({
    name: 'proyecto.stmpr',
    mimeType: 'application/zip',
    buffer: archive,
  })

  await expect
    .poll(() => projectSummary(page).then((s) => s.id), { timeout: 30_000 })
    .not.toBe(before.id)

  const after = await projectSummary(page)
  expect(after.assets.map((a) => a.name)).toEqual(before.assets.map((a) => a.name))
  expect(after.assets[0].frames).toBe(6)
  expect(after.clips).toBe(before.clips)

  // Ningún identificador de blob antiguo sobrevive al remapeo.
  for (const id of after.blobIds) expect(before.blobIds).not.toContain(id)

  // Y los medios se resuelven de verdad: el visor pinta contenido.
  await page.keyboard.press('Home')
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const canvas = document.querySelector('main canvas') as HTMLCanvasElement | null
          if (!canvas) return 0
          const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height)
          let lit = 0
          for (let i = 0; i < data.length; i += 4 * 97) if (data[i + 1] > 40) lit++
          return lit
        }),
      { timeout: 20_000 },
    )
    .toBeGreaterThan(0)
})

test('un .stmpr corrupto se rechaza con un error y no reemplaza el proyecto abierto', async ({
  page,
}) => {
  test.slow()
  await openEditor(page)
  await importPhotos(page, 5)

  const before = await projectSummary(page)
  const archive = await exportArchive(page)

  // Corromper el interior del archivo. Un único byte en len/2 resultó ser una
  // lotería: según cómo caigan los offsets (los uids del manifiesto varían de
  // tamaño), puede aterrizar en metadatos redundantes del zip (cabeceras locales
  // que el lector nunca re-valida porque navega por el directorio central) y el
  // archivo importa con los datos intactos. Se reparten 32 flips por la mitad
  // central para garantizar que al menos uno cae en payload verificado — debe
  // fallar por CRC del zip o por la suma SHA-256 del manifiesto, nunca pasar.
  const corrupted = Buffer.from(archive)
  const from = Math.floor(corrupted.length * 0.3)
  const to = Math.floor(corrupted.length * 0.7)
  for (let i = 0; i < 32; i++) {
    const target = from + Math.floor(((to - from) * i) / 32)
    corrupted[target] = corrupted[target] ^ 0xff
  }

  await page.locator('input[type="file"][accept=".stmpr,application/zip"]').setInputFiles({
    name: 'corrupto.stmpr',
    mimeType: 'application/zip',
    buffer: corrupted,
  })

  // Aparece un aviso y el proyecto abierto sigue siendo el mismo.
  await expect(
    page.getByText(/corrupt|no coincide|no se pudo importar|no es un proyecto|incompleto/i).first(),
  ).toBeVisible({ timeout: 30_000 })

  const after = await projectSummary(page)
  expect(after.id).toBe(before.id)
  expect(after.assets[0].frames).toBe(5)
})

test('exportar falla de forma explícita cuando falta un medio referenciado', async ({ page }) => {
  test.slow()
  await openEditor(page)
  await importPhotos(page, 4)

  // Borrar de IndexedDB (y de memoria) el blob del tercer frame: el proyecto sigue
  // referenciándolo, así que el archivo saldría incompleto.
  const removed = await page.evaluate(async () => {
    const state = window.__stmprStore.getState()
    const asset = state.project.assets.find((a) => a.kind === 'sequence')!
    const victim = asset.frames![2].blobId

    await new Promise<void>((resolve) => {
      const req = indexedDB.open('stopmotion-studio')
      req.onsuccess = () => {
        const tx = req.result.transaction('blobs', 'readwrite')
        tx.objectStore('blobs').delete(victim)
        tx.oncomplete = () => resolve()
        tx.onerror = () => resolve()
      }
      req.onerror = () => resolve()
    })
    return victim
  })
  expect(removed).toBeTruthy()

  // El blob sigue en memoria en esta sesión, así que forzamos una recarga para que
  // el registro sólo pueda resolverlo desde disco.
  await page.reload()
  await page.waitForTimeout(1500)

  await page.getByRole('button', { name: 'Proyectos' }).click()
  await page.getByRole('button', { name: /Exportar \.stmpr/ }).click()

  // Falla con un mensaje que nombra el problema, en vez de producir un zip mudo.
  await expect(page.getByText(/faltan .* archivo\(s\) de medios|incompleto/i).first()).toBeVisible({
    timeout: 30_000,
  })
})
