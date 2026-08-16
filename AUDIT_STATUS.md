# AUDIT_STATUS — StopMotion Studio

Auditoría del HEAD `51aca2fefb932a3802ecb45a8e2af996c1836d4d`
(rama `claude/stop-motion-studio-demo-8k7gpb`, base anterior `6a8815c`).

Este documento es el estado **real** verificado leyendo el código y ejecutando la
suite, no el reporte de finalización anterior. Se actualiza al cerrar cada fase.

---

## 0. Línea base de comandos (HEAD 51aca2f, sin modificar)

| Comando | Resultado literal |
| --- | --- |
| `npm ci` | `added 178 packages, and audited 179 packages in 1m` · `found 0 vulnerabilities` · exit 0 |
| `npm run lint` | sin salida, exit 0 |
| `npm run typecheck` | `tsc -b --force`, sin salida, exit 0 |
| `npm test` | `ℹ tests 46 · pass 46 · fail 0 · duration_ms 649.79` |
| `npm run build` | `✓ built in 13.81s`; `index-*.js 518.62 kB` (gzip 161.50), `webcodecsExporter-*.js 487.39 kB`, `zip.js-*.js 126.82 kB` + warnings `INEFFECTIVE_DYNAMIC_IMPORT` (audio/engine) y "chunks larger than 500 kB" |
| `npm run e2e` | **9 tests · 4 passed · 1 failed · 4 did not run** (`mode: 'serial'` aborta el resto). Falla `recargar restaura el proyecto con sus fotos (persistencia real)` en `e2e/editor.spec.ts:101`. |

> **La suite E2E del HEAD auditado NO pasa.** El mismo test **pasa aislado**
> (`npx playwright test -g "recargar restaura"` → `1 passed`), de modo que es
> **flaky**, no un fallo determinista. La causa es exactamente P0-2: el indicador
> «Guardado» no es una barrera real (se enciende tras escribir el JSON, sin esperar
> a los blobs ni a la escritura pendiente del clip añadido por el doble clic), así
> que el test recarga sobre un estado que puede no estar confirmado. Se corrige
> haciendo el guardado atómico, no relajando la aserción.

### 0.1 Corrección al enunciado de la auditoría recibida

> «Confirma que `tests/fpsRetime.test.ts` está vacío.»

**Falso en este HEAD.** El archivo tiene 130 líneas y **4 tests que se ejecutan y
pasan** dentro de los 46 totales:

- `bajar de 12 a 6 FPS duplica duraciones, inicios y el total del proyecto`
- `volver a subir el FPS restaura la línea de tiempo original`
- `el retiming respeta el sourceTickOffset de un clip dividido`
- `un proyecto vacío dura cero (nunca cinco segundos fantasma)`

No se elimina ni se reescribe; se amplía. Lo que **sí** falta es cobertura de las
propiedades exigidas (split→join, clamp a fuente, holds tras split, velocidades
0.25/0.5/1/2/4, frames desactivados), que se añade en la Fase 1/9.

---

## 1. Matriz función → estado real

Leyenda de estado: **OK** (implementado y verificado) · **PARCIAL** (funciona en un
subconjunto y la UI no lo dice) · **ROTO** (falla en el caso que promete) ·
**AUSENTE** (no existe) · **PROTOTIPO** (control visible que no hace lo que promete).

### 1.1 P0 — bloqueantes confirmados en código

| # | Función | Estado real | Evidencia en código | Prueba existente | Criterio de aceptación |
| --- | --- | --- | --- | --- | --- |
| P0-1 | Chroma key sobre **vídeo** | **ROTO** | `src/ai-tools/chromaKey.ts:63-65` usa `'width' in frame ? frame.width : 0`. Un `HTMLVideoElement` **sí** tiene `.width` (atributo HTML), que vale `0` cuando no se fija → `w=0` → `return null` → el croma se descarta en silencio. El compositor ya tiene el helper correcto (`frameSize()` en `player/compositor.ts:63`) pero **no** se comparte. | Ninguna. El E2E `el chroma key elimina el verde de verdad` usa el clip **procedural** de demo (canvas), no vídeo. | Helper único de dimensiones para ImageBitmap/Canvas/Image/Video/VideoFrame; croma real sobre vídeo importado; matte avanza por frame; E2E con vídeo verde generado. |
| P0-2 | Persistencia atómica / "Guardado" veraz | **ROTO** | `media/importer.ts:93,94,121,160,166,195`, `panels/FrameStrip.tsx:183,184`, `capture/CaptureStudio.tsx:254,255,263`: `void persistBlob(...).catch(() => {})`. `projectRepository.ts:264 flushSave()` marca `'saved'` tras escribir **solo el JSON**, sin esperar blobs. | E2E `recargar restaura el proyecto con sus fotos` (pasa por casualidad: sin presión de cuota los blobs sí llegan). | Cola de escrituras; asset no importado hasta persistir; "Guardado" sólo con JSON + todos los blobs confirmados; estado "Medios pendientes"; error de cuota visible. |
| P0-2b | Verificación de restauración | **PARCIAL** | `projectRepository.ts:215-223` comprueba **sólo** `asset.frames?.[0]?.blobId`. Una secuencia con el blob 3 borrado se abre como íntegra y pinta negro. | Ninguna. | Verificar todos los blobs de todas las secuencias; reportar ids y nombres; permitir relocalizar/eliminar. |
| P0-3 | Eliminar proyecto abierto + GC | **ROTO (pérdida de datos)** | `ProjectsModal.tsx:107-117 remove()` no excluye `project.id` actual. `deleteProjectFromDb()` → `garbageCollectBlobs()` (`projectRepository.ts:67-85`) recorre **sólo `db.projects`**; el proyecto abierto en memoria, las escrituras pendientes y el historial de undo no cuentan → sus blobs se borran en bloque. | Ninguna. | Prohibir borrar el proyecto abierto sin cambiar antes; GC que considera proyecto abierto + cola + undo; GC incremental. |
| P0-4 | Rangos de fuente (split/trim vs edición de frames) | **ROTO** | `state/store.ts:352-373 updateFrames()` re-tempa **todos** los clips del asset con `retimeSequence()` (`store.ts:380-385`), que fija `duration = ticksDuration(ticks - offset)`. Un clip dividido se expande hasta el final del asset y **solapa** a su vecino. Igual en `setProjectFps` (`store.ts:181-184`). No existe `sourceTickDuration` ni `followAsset` en `state/types.ts:88-95`. | Ninguna que edite frames **después** de un split. | `sourceTickDuration` + `followAsset` explícitos; split reparte el rango; trim no excede la fuente; holds tras split no solapan; `loop` explícito para audio/vídeo. |
| P0-5 | Undo/redo de medios | **ROTO** | `state/store.ts:308-320 removeAsset()` llama `assetRegistry.dispose(id)` **antes** de `pushHistory()`. Undo restaura el estado serializable pero el runtime (objectURL, `<video>`, `AudioBuffer`, thumbnails) ya está destruido. | Ninguna. | Undo de eliminar imagen/vídeo/audio, de sustituir frame y de captura, restaurando runtime. |
| P0-6 | `.stmpr` íntegro | **PARCIAL/INSEGURO** | `export/stmpr.ts`: sin SHA-256 ni tamaño verificado; `if (!blob) continue` (línea 83) **omite blobs en silencio**; sin límite de nº de entradas ni de bytes descomprimidos totales; sin rechazo de rutas duplicadas ni de manifiesto duplicado; sin rollback (los blobs se escriben uno a uno con `persistBlob`, línea 182); `ZipWriter`/`ZipReader` sin `finally`; `migrateProject` sólo valida `clips`/`tracks` como arrays. | Ninguna (0 tests de `.stmpr`). | Exportar falla si falta blob; SHA-256 + tamaño + MIME por archivo; límites; importación transaccional con rollback; cierre garantizado. |
| P0-7 | Decodificación de vídeo | **PARCIAL** | Mediabunny 1.54 se usa **sólo** para output (`export/webcodecsExporter.ts`). La lectura de vídeo va por un único `<video>` compartido por asset (`media/assetRegistry.ts:272-280`, `player/compositor.ts:183-218`): **dos clips del mismo asset con offsets distintos son imposibles** (seeks en conflicto). Sin cache LRU de frames, sin AbortSignal, `setTimeout(done, 1500)` nunca se cancela (`compositor.ts:216`). El **audio embebido en el vídeo se ignora por completo** (`importVideo` no lo detecta). | Ninguna con vídeo real importado. | Decoder por asset (`CanvasSink`/`VideoSampleSink` de mediabunny, APIs verificadas en `node_modules`); cache LRU; cancelación; audio embebido conmutable y mezclado. |

### 1.2 Prototipos y afirmaciones falsas en la UI/documentación

| Elemento | Estado | Evidencia | Acción exigida |
| --- | --- | --- | --- |
| Botón «Ver estado de la función» (seguimiento) | **PROTOTIPO** | `panels/AiPanel.tsx:257-267`: sólo dispara un toast «planificado para la siguiente fase». Badge «Prototipo». | Sustituir por tracking real (OpenCV.js LK) o eliminar la sección entera. |
| `segmentSubject()` | **PLACEHOLDER** | `ai-tools/backgroundRemoval.ts:120-122`: `throw new Error(...)`. No lo llama nadie. | Implementar o eliminar de código y documentación. |
| README «funciona también sobre vídeo» (chroma) | **FALSO** | README línea 67 vs P0-1. | Corregir tras arreglar P0-1. |
| README «Autosave con indicador veraz» | **FALSO** | README línea 80 vs P0-2. | Corregir tras arreglar P0-2. |
| README «Restauración completa al recargar» | **FALSO** | README línea 82 vs P0-2b. | Corregir. |
| README «más rápido que tiempo real» | **NO VERIFICADO** | README línea 90. Depende del encoder; no hay medición. | Reformular o medir. |
| README «tracking/segmentación incompatible con una app estática» | **FALSO** | README líneas 179-181. OpenCV.js y onnxruntime-web corren en el navegador desde el mismo origen. | Corregir. |
| README «21 sonidos y 2 pistas» | **CONTEO MANUAL** | README línea 74. | Sustituir por hechos verificables o test de catálogo. |

### 1.3 Funciones existentes que **sí** están implementadas (conservar)

| Función | Estado | Prueba |
| --- | --- | --- |
| Matemática de ticks/holds/offsets (`core/time.ts`) | **OK** | `tests/time.test.ts`, `tests/sequence.test.ts` (32 tests) |
| Split con offsets de fuente por tipo de clip | **OK** para el split en sí | `tests/clipOps.test.ts`, `tests/sequence.test.ts` |
| Retiming de FPS del proyecto | **OK** | `tests/fpsRetime.test.ts` (4 tests) |
| Chroma YCbCr + despill sobre **secuencias/imágenes** | **OK** | E2E `el chroma key elimina el verde de verdad` |
| Importación de fotos con orden natural | **OK** | E2E `importar 10 fotos…` |
| Editor granular de frames (duplicar/hold/eliminar) | **OK** | E2E `la tira de frames permite…` |
| Exportación WebCodecs con validación de contenedor | **OK** (contenedor), **débil** en aserción E2E (`size > 50_000`) | E2E `un proyecto vacío no puede exportar…` |
| Captura con cámara falsa | **OK** (básico) | E2E `el estudio de captura fotografía frames…` |
| 30 efectos procedurales Canvas 2D | **OK** — pero son de la base `6a8815c`, no trabajo nuevo | `tests/effects.test.ts` |

### 1.4 Ausencias frente al criterio de aceptación

> **Nota histórica:** esta tabla describe el HEAD auditado (`51aca2f`). Todo lo
> marcado AUSENTE/ROTO aquí fue implementado o corregido en las fases 2–8 — el
> estado actual y su verificación están en §4 y §7.

| Área | Estado |
| --- | --- |
| Pistas dinámicas (crear/renombrar/reordenar/altura/solo/bloquear) | **AUSENTE** — 5 pistas fijas en `store.ts:14-20` |
| Timeline: multi-selección, copiar/cortar/pegar, marcadores, in/out, loop, fit, panel redimensionable | **AUSENTE** — altura fija `h-[264px]` en `App.tsx:195` |
| Transformación visual con handles (react-moveable) | **AUSENTE** |
| Keyframes | **AUSENTE** |
| Máscaras (rect/elipse/polígono/pincel, feather, invertir) | **AUSENTE** |
| GrabCut (OpenCV.js) | **AUSENTE** |
| Tracking real (LK optical flow) | **AUSENTE** (sólo el prototipo de §1.2) |
| Backend GPU (PixiJS) y 20 efectos nuevos | **AUSENTE** |
| `effectSeed` por clip | **ROTO** — `compositor.ts:136` usa `hashString(clip.effectId ?? clip.id)`: **todos** los clips del mismo efecto comparten semilla |
| Voice-over (MediaRecorder + micrófono) | **AUSENTE** |
| Cadena de efectos de voz (Tone.js) | **AUSENTE** |
| Música procedimental editable/determinista | **PARCIAL** — 2 pistas fijas en `audio/library.ts`, sin BPM/tonalidad/seed |
| Mezcla: pan, solo, ducking, master meter, anti-clipping | **AUSENTE** |
| Captura: `MediaTrackCapabilities`, histograma, zebras, focus peaking, safe areas | **AUSENTE** |
| Exportación: toggle de audio, resolución personalizada, fit, fondo, rango in/out, estimación de memoria, streaming | **AUSENTE** |
| Virtualización de la tira de frames | **AUSENTE** |
| `window.__stmprStore` sin bandera DEV | **PENDIENTE** — expuesto siempre (`src/main.tsx`) |
| Lazy-load de motores pesados | **PARCIAL** — zip.js y webcodecs sí; `audio/engine` tiene import dinámico inefectivo |

---

## 2. Riesgos de pérdida de datos (orden de prioridad)

1. **Eliminar el proyecto abierto** borra sus blobs mientras sigue en pantalla (P0-3).
2. **Fallo de cuota al importar** deja el proyecto marcado «Guardado» con medios que
   no existen en disco (P0-2).
3. **Editar frames tras un split** produce clips solapados con duración inventada (P0-4).
4. **Undo tras eliminar un asset** deja el proyecto con referencias a un runtime
   destruido (P0-5).
5. **Importar un `.stmpr` corrupto** escribe blobs a medias sin rollback (P0-6).

---

## 3. APIs reales de Mediabunny 1.54 verificadas en `node_modules`

Comprobado en `node_modules/mediabunny/dist/mediabunny.d.ts` (no inventado):

| Clase / función | Firma relevante |
| --- | --- |
| `Input` | `new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) })`; `getPrimaryVideoTrack()`, `getPrimaryAudioTrack()`, `computeDuration()`, `dispose()` |
| `InputVideoTrack` | `canDecode()`, `getDecoderConfig()`, `displayWidth/displayHeight`, `getRotation()`, `computeFrameRateMetrics()` |
| `CanvasSink` | `new CanvasSink(track, { width, height, fit, alpha, poolSize, decoderOptions })`; `getCanvas(ts): Promise<WrappedCanvas \| null>`; `canvases(start, end)`; `canvasesAtTimestamps(iterable)` |
| `VideoSampleSink` | `getSample(ts): Promise<VideoSample \| null>`; `samples()`; `samplesAtTimestamps()` |
| `AudioBufferSink` | `new AudioBufferSink(audioTrack)`; `getBuffer(ts)`; `buffers(start, end)`; `buffersAtTimestamps()` |
| `WrappedCanvas` | `{ canvas: HTMLCanvasElement \| OffscreenCanvas; timestamp: number; duration: number }` |
| Output (ya en uso) | `Output`, `Mp4OutputFormat`, `WebMOutputFormat`, `CanvasSource`, `AudioBufferSource`, `BufferTarget`, `canEncodeVideo/Audio` |

Conclusión: **no hace falta una alternativa externa**; la ruta de decodificación por
asset se construye sobre `Input` + `CanvasSink`/`AudioBufferSink`, servidos desde el
propio bundle (sin CDN).

---

## 4. Estado de las fases

| Fase | Estado |
| --- | --- |
| 0 — Reproducción y matriz | **COMPLETA** (§0–§3 de este documento) |
| 1 — P0 | **COMPLETA** (§5) |
| 2 — Editor profesional (pistas dinámicas, timeline, transform, keyframes) | **COMPLETA** (§7) — pistas dinámicas, multi-selección/copiar/pegar, marcadores, In/Out, loop, panel redimensionable, handles react-moveable, keyframes con easing y horneado al dividir |
| 3 — Máscaras, GrabCut, tracking (OpenCV.js) | **COMPLETA** (§7) — máscaras vectoriales, GrabCut con OpenCV.js 4.13.0 vendorizado, tracking LK con validación ida-vuelta. SAM 2 **no** integrada: la especificación admite GrabCut como alternativa terminada (decisión en THIRD_PARTY_NOTICES.md) |
| 4 — Efectos y 20 nuevos | **COMPLETA** (§7) — 20 efectos nuevos (total 50) con modo de fusión. **PixiJS descartado a propósito**: duplicar Canvas 2D + GPU rompería la paridad previsualización = exportación; Canvas 2D es la implementación única |
| 5 — Voz, efectos de voz, música paramétrica, mezcla | **COMPLETA** (§7) — voice-over, efectos de voz offline deterministas, música por semilla a nivel de sample, mezclador con pan/solo/ducking/medidor. **Tone.js descartado**: Web Audio puro renderiza idéntico en vivo y offline |
| 6 — Captura avanzada (capabilities, histograma, zebras, safe areas) | **COMPLETA** (§7) — sliders sólo si `MediaTrackCapabilities` los expone, histograma, zebras, peaking, áreas seguras, onion siguiente, wake lock, inserción tras el frame seleccionado |
| 7 — Exportación | **COMPLETA** (§7) — resolución personalizada saneada, fit, color de fondo, WebM VP9 con alfa (detección real), rango In→Out, estimación de memoria (aviso/ rechazo), streaming a disco con `StreamTarget` |
| 8 — Rendimiento y limpieza | **COMPLETA** (§7) — tira de frames virtualizada, evicción de `blobStore`, `__stmprStore`/`__stmprRenderFrame` sólo bajo DEV o bandera E2E, chunks de arranque < 400 kB, sin `INEFFECTIVE_DYNAMIC_IMPORT` |
| 9 — Pruebas | **COMPLETA** — 149 unitarias + 40 E2E en 10 suites, todas verdes (§7) |

---

## 5. Fase 1 — qué se corrigió y cómo está verificado

| # | Problema | Estado | Verificación |
| --- | --- | --- | --- |
| P0-1 | Croma sin efecto sobre vídeo (`frame.width` de un `<video>` vale 0) | **CORREGIDO** | `src/media/drawable.ts` como único helper de dimensiones · `tests/drawable.test.ts` (9) · E2E `el chroma key elimina el verde de un VÍDEO importado y el matte avanza por frame` |
| P0-2 | Persistencia silenciosa y "Guardado" mentiroso | **CORREGIDO** | `src/persistence/mediaQueue.ts` · `flushSave` espera medios, verifica blobs y sólo entonces escribe · estados `Cambios sin guardar` / `Medios pendientes` / `Sin espacio` con reintento · E2E de persistencia ya no es flaky (3/3 con `--repeat-each=3`) |
| P0-2b | Restauración comprobaba sólo `frames[0]` | **CORREGIDO** | `verifyProjectBlobs` recorre todos los blobs y reporta ids y posiciones exactas |
| P0-3 | Eliminar el proyecto abierto borraba sus medios | **CORREGIDO** | Botón deshabilitado + rechazo explícito · GC con `liveBlobProvider` (proyecto abierto + todo el historial) |
| P0-4 | `updateFrames` expandía todos los clips hasta el final del asset | **CORREGIDO** | `src/state/sourceRange.ts` con `sourceTickDuration`/`sourceSpanSec`/`followAsset`/`loop` · `tests/sourceRange.test.ts` (23) · `e2e/ranges.spec.ts` (3) |
| P0-5 | Undo de eliminación de medios restauraba estado sin runtime | **CORREGIDO** | `releaseUnreachableRuntimes` sustituye al `dispose()` prematuro · `tests/mediaLifecycle.test.ts` (6) |
| P0-6 | `.stmpr` sin checksums, límites, ni rollback | **CORREGIDO** | SHA-256 + tamaño + MIME por entrada, manifiesto al final, límites de entradas/bytes, rutas y manifiestos duplicados rechazados, importación transaccional con rollback · `tests/stmpr.test.ts` (12) · `e2e/archive.spec.ts` (3) |
| P0-7 | Un único `<video>` compartido; audio del contenedor ignorado | **CORREGIDO** | `src/media/videoDecoder.ts` (mediabunny `CanvasSink`/`AudioBufferSink`), cache LRU, sinks preview/exacto, `AbortSignal` · E2E `dos clips del mismo vídeo con offsets distintos` y `el audio embebido…` |

### Defectos adicionales encontrados **por** las pruebas nuevas

1. **Todos los frames exportados de un vídeo importado eran idénticos.**
   `prepareFrame` se llamaba en modo vista previa mientras `renderFrame` se ejecutaba
   en modo exacto, así que la cache de resolución completa quedaba vacía y el
   compositor reutilizaba el mismo frame. Lo detectó la comprobación de movimiento
   del archivo reabierto, no el tamaño del fichero.
2. **La vista previa no se repintaba al llegar un frame decodificado**, así que un
   scrub sobre vídeo se quedaba en negro hasta que otra cosa invalidaba el lienzo.
3. **«Nuevo proyecto» no quedaba registrado como proyecto abierto**: al recargar se
   reabría el proyecto anterior y el trabajo nuevo parecía perdido (seguía en
   IndexedDB, simplemente no se abría). Lo detectó `e2e/archive.spec.ts`.
4. **El indicador de guardado conservaba un «Guardado» anterior** mientras se
   acumulaban ediciones sin escribir. Era la causa real de la inestabilidad del E2E
   de persistencia y la misma clase de mentira que el resto de la fase eliminaba.

### Prototipos eliminados

- La sección **«Seguir objeto»** del panel (con su botón «Ver estado de la función»
  que sólo lanzaba un toast) se ha **eliminado**. No se anuncia tracking en ninguna
  parte de la interfaz.
- **`segmentSubject()`** se ha eliminado del código, no sólo de la interfaz.
- La pestaña **«IA»** pasa a llamarse **«Fondo»**: lo que hay es chroma key y
  detección del color dominante del borde, no un modelo.

---

## 6. Pendiente y decisiones (lista exacta, sin adornos)

**No implementado, con decisión documentada:**

- **Segmentación por modelo (SAM 2 / onnxruntime-web).** La especificación la
  contemplaba con GrabCut como alternativa terminada; GrabCut está implementado,
  probado y persiste su matte. Integrar SAM 2 exigiría distribuir un checkpoint de
  ~150 MB desde el propio origen, contrario al objetivo local-first ligero.
- **Backend GPU (PixiJS).** Descartado: el requisito de paridad
  previsualización = exportación exige una única implementación de render, y esa
  implementación es el compositor Canvas 2D que comparten visor y exportadores.
- **Tone.js.** Descartado: los efectos de voz y la música se renderizan con
  `OfflineAudioContext` y síntesis a nivel de sample, deterministas e idénticos en
  vivo y en exportación.

**Limitaciones técnicas vigentes (también en README):** tracking sólo de
traslación; GrabCut segmenta el frame actual (no re-segmenta frame a frame); sin
time-stretch de audio; WebM alfa sólo donde VP9-alpha existe; mediabunny es un
chunk perezoso de ~654 kB que no puede subdividirse (fuera del grafo de arranque).

**Flakiness resuelta:** `e2e/archive.spec.ts` («.stmpr corrupto») fallaba de forma
intermitente. Causa raíz doble, ya corregida: (1) el test volteaba **un** byte en
`len/2`, que según los offsets podía caer en metadatos redundantes del zip
(cabeceras locales que el lector no re-valida) y el archivo importaba con datos
intactos — ahora corrompe 32 bytes repartidos por la mitad central; (2) cuando la
corrupción caía en payload, zip.js rechazaba con el mensaje crudo del
`DecompressionStream` («The compressed data was not valid…») en vez de un error
propio — `importStmpr` ahora envuelve el fallo de extracción con un mensaje honesto
en español y trata los thumbnails corruptos como no fatales (son regenerables).
Verificado con `--repeat-each=3` → 9/9. Nota operativa: `reuseExistingServer`
puede dejar un `vite preview` huérfano sirviendo un build viejo en 4173; si un fix
«no surte efecto» en E2E, comprobar el puerto.

---

## 7. Fases 2–8 — qué se construyó y cómo está verificado

Comandos al cierre (2026-08-15): `npm run lint` exit 0 · `npm run typecheck`
exit 0 · `npm test` → `tests 149 · pass 149 · fail 0` · `npm run build` ✓ ·
`npx playwright test` → `40 passed (2.0m)` · `npm audit` → `found 0
vulnerabilities`.

| Área | Implementación | Verificación |
| --- | --- | --- |
| Pistas dinámicas | `addTrack`/`removeTrack`/`moveTrack` en `state/store.ts` (vídeo se apila arriba, audio abajo, siempre queda una de cada tipo) | `tests/editorOps.test.ts` · E2E `editorPro` «crear, renombrar, reordenar y eliminar pistas» |
| Multi-selección / copiar / pegar / marcadores / In-Out / loop | `selectedClipIds`, `markers`, `setWorkArea` (normaliza inversiones), pegado en el playhead | `tests/editorOps.test.ts` · E2E `editorPro` (2 tests) |
| Panel redimensionable + tira virtualizada | asa de arrastre en `App.tsx`; `FrameStrip` renderiza sólo el rango visible | E2E `editorPro` «el panel del timeline se redimensiona» |
| Handles de transformación | `react-moveable` 0.56 en `TransformOverlay`, misma matemática que el inspector | E2E `editorPro` «los handles aparecen y arrastran el clip» |
| Keyframes | `state/keyframes.ts` (easing lineal/in/out/inOut/hold), horneado de valores al dividir, regla NLE en el inspector | `tests/keyframes.test.ts` · E2E `editorPro` «el diamante crea y la reproducción interpola» |
| Máscaras vectoriales | `MaskOverlay` (dibujo con inversión completa del pipeline de transformación) + `maskRenderer` (feather/expand/invert/matte, cache por firma) | E2E `masking` «una máscara rectangular… recorta el clip de verdad» |
| GrabCut | `ai-tools/grabcut.ts` sobre OpenCV.js 4.13.0 vendorizado (SHA-256 en THIRD_PARTY_NOTICES); matte como blob del proyecto, remapeado por `.stmpr`, GC-safe | E2E `masking` «GrabCut segmenta… y guarda el matte como blob» (verifica el blob en IndexedDB y los píxeles) |
| Tracking | `ai-tools/tracker.ts`: LK piramidal con validación ida-vuelta, re-detección, confianza real; aplicable a transform o máscara con nudge | E2E `masking` «el tracking sigue el cuadrado rojo…» (verifica dx creciente, dy estable y confianza) |
| 20 efectos nuevos | `effects/renderersExtra.ts` fusionado en los catálogos overlay/post, parámetro de blend | `tests/effects` · E2E `effects` (determinismo por semilla, píxeles distintos de la base) |
| Voz + efectos de voz | `VoiceRecorder` (tomas, re-grabación) · `audio/voiceFx.ts` (gate → EQ/comp → pitch granular → distorsión → delay → reverb IR sembrada), cache por firma | E2E `audio` «grabar voz con el micrófono falso crea asset y clip» |
| Música paramétrica | `audio/musicGenerator.ts` sembrado con mulberry32, síntesis a nivel de sample | `tests/audio.test.ts` (mismos bytes con la misma semilla) · E2E `audio` |
| Mezclador | `audio/mixGraph.ts`: curvas de volumen/pan por keyframe, fades, ganancia/pan por pista, ducking (0.3, rampa 0.18 s), compartidas en vivo y offline | `tests/audio.test.ts` · E2E `audio` «el máster WAV… respeta el ducking» |
| Captura avanzada | `capture/captureAids.ts` + `CaptureStudio`: capabilities reales, histograma, zebras, peaking, áreas seguras, onion siguiente, wake lock, inserción tras el frame seleccionado | E2E `capture` (3 tests) |
| Exportación completa | `exportGeometry.ts` (fit/rango/estimación) · `webcodecsExporter` (alfa VP9, `StreamTarget`, `writable.abort()` en cancelación) · `ExportModal` (resolución personalizada saneada, fondo, estimación visible) | `tests/exportGeometry.test.ts` · E2E `exporting` (4 tests, archivos reabiertos y verificados) |
| Rendimiento | chunks de arranque < 400 kB (verificado contra `dist/index.html`), mediabunny/zip.js/OpenCV perezosos, `__stmprStore` sólo DEV/bandera E2E, evicción de `blobStore` | build limpio de `INEFFECTIVE_DYNAMIC_IMPORT` · E2E usa la bandera `stmpr.e2e` |

### Defectos reales encontrados y corregidos durante las fases 2–8

1. **Deadlock del `then` de emscripten (OpenCV.js).** El objeto `cv` expone un
   `then` que se devuelve a sí mismo; resolver una Promise con él recursa para
   siempre en la cola de microtareas y congela la pestaña sin error. Se elimina
   `then` antes de resolver (`ai-tools/opencv.ts`). Encontrado porque el E2E de
   GrabCut colgaba la página entera.
2. **Matte vacío cacheado para siempre.** El primer render tras asignar
   `mask.bitmapBlobId` ocurría antes de decodificar el PNG; el matte vacío quedaba
   cacheado bajo una firma que no cambiaba al llegar el bitmap. La firma ahora
   incluye el estado de decodificación y `prepareFrame` espera el matte
   (`ensureMaskBitmap`) para que la exportación nunca componga sin él.
3. **Mediana par sesgada en el tracker.** Con 2 features, `sorted[len/2]` elegía
   siempre el peor desplazamiento; un solo matching falso arrastraba dy medio
   frame. Mediana real (promedio del par central) + validación ida-vuelta.
4. **Frames exportados idénticos** (`prepareFrame` preview vs `renderFrame` exact)
   — ya documentado en §5, detectado por la verificación de movimiento.
5. **«Nuevo proyecto» no quedaba registrado como abierto** — detectado por
   `e2e/archive.spec.ts`, corregido en la suscripción de autosave.
