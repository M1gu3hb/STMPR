# StopMotion Studio

**Crea escenas. Añade efectos. Da vida a tus figuras.**

Estudio web **local-first** para crear vídeos de stop motion con figuras, juguetes,
miniaturas y dioramas: captura con cámara, editor granular de fotogramas, timeline
multipista, pantalla verde real, efectos de acción procedurales, sonido sintetizado y
exportación MP4/WebM — todo dentro del navegador, sin backend, sin cuentas y sin
enviar un solo byte de tus medios a ningún servidor.

> Este README describe **sólo lo que está implementado y verificado por pruebas**.
> Lo que falta está en [AUDIT_STATUS.md](./AUDIT_STATUS.md), incluida la lista de
> funciones planificadas que **no** existen todavía.

## Privacidad

Todo se procesa **localmente en tu navegador**. Las fotos, vídeos, audio y proyectos
se guardan en IndexedDB de tu equipo y nunca se suben a ningún servicio. No hay
cuentas, ni analítica, ni llamadas de red durante el uso normal. El botón "Proteger
datos" pide al navegador (`navigator.storage.persist()`) que no borre tu
almacenamiento si necesita espacio.

## Arranque rápido

```bash
npm ci
npm run dev      # http://localhost:5173
```

| Comando | Qué hace |
| --- | --- |
| `npm run dev` | Servidor de desarrollo |
| `npm run build` | Typecheck + build de producción en `dist/` |
| `npm run preview` | Sirve el build de producción |
| `npm run lint` | ESLint |
| `npm run typecheck` | TypeScript estricto |
| `npm test` | Tests unitarios (runner de Node) |
| `npm run e2e` | Suite E2E con Playwright (ver abajo) |

## Funciones implementadas

**Stop motion**
- Importación de múltiples fotos (o carpeta completa) con orden natural
  (`frame2` antes que `frame10`); los originales nunca se reescalan.
- Cada fotografía es un **FrameItem** editable: reordenar con arrastre
  (multi-selección con Ctrl/Shift), duplicar (comparte la foto, no copia bytes),
  eliminar, activar/desactivar, holds de exposición 1–12, notas y sustitución de
  imagen.
- Control de FPS (6/8/12/15/24) que **retempa el proyecto completo**: duraciones,
  inicios de clips y beats de efectos/sonido escalan coherentemente. El audio
  grabado conserva su longitud real; sólo los lechos sintetizados se estiran.
- **Estudio de captura** con la cámara del equipo: selección de dispositivo y
  resolución, onion skin ×1/×2, cuadrícula 3×3 con centro, cuenta regresiva
  0/2/5/10 s, intervalómetro, espejo solo-preview, sonido de obturador y captura
  con barra espaciadora. Requiere HTTPS o localhost.

**Edición y rangos de fuente**
- Timeline multipista con **pistas dinámicas**: añadir/quitar/reordenar pistas de
  vídeo y audio (siempre queda al menos una de cada tipo), arrastre entre pistas
  compatibles, imán a bordes y playhead, zoom, **trim izquierdo/derecho** y
  **split (tecla S)**. El panel del timeline es **redimensionable** arrastrando su
  borde superior, y la tira de frames está **virtualizada** (soporta cientos de
  fotos sin degradar el desplazamiento).
- **Multi-selección de clips** (Ctrl/Shift+clic), copiar/pegar (Ctrl+C/Ctrl+V) en
  el playhead, **marcadores** con nombre en la regla, y **área de trabajo In/Out**
  (I/O) que acota reproducción en bucle y exportación.
- **Handles de transformación sobre el visor** (react-moveable): mover, escalar y
  rotar el clip seleccionado directamente en la vista previa, con la misma
  matemática que el inspector.
- **Keyframes por clip** (posición, escala, rotación, opacidad, volumen, pan) con
  easing lineal/entrada/salida/ambos/escalón; al dividir un clip los valores del
  corte se **hornean** en ambas mitades. Cuando una propiedad tiene keyframes, los
  controles del inspector escriben un keyframe en el playhead (regla NLE estándar).
- **Rango de fuente explícito por clip.** Un clip recién creado *sigue a su asset*:
  importar más fotos o alargar un hold lo alarga. Al dividir o recortar, el rango
  queda **fijado** — las dos mitades suman exactamente el rango original — y a
  partir de ahí ninguna edición de frames las expande ni las solapa.
- El recorte **no puede reservar tiempo sin fuente detrás**: ni hacia fuera por la
  izquierda (se detiene en el tick 0 del medio) ni hacia la derecha (se detiene al
  final del metraje). Si quieres repetir, el clip tiene una propiedad `loop`
  explícita; nada entra en bucle por haber alargado un hueco.
- Si la fuente de un rango desaparece, el clip informa duración cero en vez de
  inventar segundos.
- Inspector contextual con transformación (posición, escala, rotación, opacidad),
  velocidad, volumen y fades.
- Deshacer/rehacer (60 niveles), **incluida la eliminación de medios**: el runtime
  (object URL, `<video>`, `AudioBuffer`, decodificador) se conserva mientras algún
  paso del historial pueda volver a él, y sólo se libera cuando ya no es alcanzable.
- Atajos: Espacio reproduce · ←/→ frame a frame (cuantizado a la rejilla) ·
  S divide · Supr elimina · Ctrl+Z/Ctrl+Shift+Z · Ctrl+D duplica · Home al inicio.

**Pantalla verde y fondo**
- Chroma key real en **YCbCr** con matte alfa completo: tolerancia, suavizado,
  intensidad, despill por canal, erosión/dilatación del matte, desenfoque de borde,
  invertir y vista de matte. Presets verde/azul/blanco/negro y **cuentagotas sobre
  la vista previa**.
- **Funciona sobre vídeo importado**, verificado por E2E con metraje generado por el
  propio test: el fondo verde desaparece y el matte **avanza frame a frame** (no se
  congela en el primero). La vista previa procesa un proxy de 960 px de lado largo;
  la exportación aplica el croma a resolución completa.
- "Quitar fondo" automático por detección del color dominante del borde: funciona
  con fondos planos (cartulina, pared lisa, pantalla verde) y lo dice cuando el
  fondo no es uniforme. **No hay segmentación por modelo** en esta versión.

**Máscaras, GrabCut y seguimiento (OpenCV.js local)**
- **Máscaras vectoriales no destructivas** dibujadas sobre el visor: rectángulo,
  elipse, polígono, pincel y borrador, en coordenadas del medio (siguen al clip
  aunque esté rotado, escalado o recortado), con feather, expandir/contraer,
  invertir y vista de matte.
- **GrabCut** (OpenCV.js 4.13.0 oficial, vendorizado y servido desde el propio
  origen, carga perezosa de ~10,5 MB): rodea el sujeto con un recuadro, refina con
  trazos de sujeto/fondo, y el matte resultante se guarda como blob PNG del
  proyecto — persiste, viaja en el `.stmpr` y se aplica idéntico en la exportación.
- **Seguimiento de objetos** por flujo óptico Lucas-Kanade con validación
  ida-vuelta (un matching falso no sobrevive al viaje de regreso), re-detección
  automática de features y confianza real por frame. La trayectoria es
  serializable y puede aplicarse a la **transformación** del clip o al
  **desplazamiento de su máscara**, con corrección manual (nudge) por punto.

**Vídeo importado**
- Decodificación **por asset** con acceso aleatorio por timestamp (mediabunny
  `CanvasSink`), con cache LRU de frames y sinks separados para vista previa
  (escalada) y exportación (resolución completa).
- Dos clips del mismo vídeo pueden mostrar **instantes distintos a la vez**; antes
  compartían un único `<video>` y se peleaban por `currentTime`.
- El **audio propio del contenedor** se detecta al importar, se mezcla en la
  reproducción y en la exportación, y se puede silenciar por clip desde el
  inspector.

**Efectos y sonido**
- **50 efectos procedurales** en Canvas 2D (overlay/cámara/post): los 30 de la base
  más 20 nuevos (aura eléctrica, estela de imágenes, carga de energía, lluvia,
  nieve, niebla, glitch, VHS, medios tonos, viñeta animada…), con parámetro de
  **modo de fusión** donde aplica. Canvas 2D es la implementación única: el visor
  y ambos exportadores dibujan con el mismo código (paridad garantizada), por eso
  **no** hay backend PixiJS duplicado.
- **Semilla por clip** (`effectSeed`), persistida: dos clips del mismo efecto ya no
  dibujan el mismo patrón; al dividir, ambas mitades conservan la semilla.
- Sonidos y pistas musicales **sintetizados** con Web Audio — cero samples, cero
  derechos de terceros; las formas de onda del timeline son reales.
- El bucle es una propiedad explícita del clip. Los lechos de música y ambiente se
  crean con bucle activado; el resto suena una vez.

**Voz, música paramétrica y mezclador**
- **Grabación de voz** con el micrófono (toma por toma, con re-grabación) que
  entra al timeline como clip de audio normal.
- **Efectos de voz** pre-renderizados con Web Audio puro (offline, deterministas):
  robot, monstruo, ardilla, eco, radio, cueva… El buffer procesado se cachea por
  firma y suena idéntico en reproducción y exportación.
- **Música paramétrica**: generador determinista por semilla (estilo, tempo,
  intensidad, duración) sintetizado a nivel de sample — regenerar con la misma
  semilla produce exactamente los mismos bytes.
- **Mezclador real por pista**: ganancia, pan, solo y mute, **ducking** automático
  de la música bajo la voz (–balance configurable) y medidor de nivel del máster.
  Las curvas de mezcla (`mixGraph.ts`) son las mismas en vivo y en la exportación.

**Captura avanzada**
- Controles de cámara reales vía `MediaTrackCapabilities`: exposición, ISO,
  balance de blancos, enfoque y zoom cuando el hardware los expone (sliders sólo
  si existen — nada de controles falsos).
- Ayudas de composición: **histograma RGB en vivo, zebras de sobreexposición,
  focus peaking, áreas seguras** y cuadrícula; onion skin también respecto al
  **frame siguiente** (para animar hacia atrás), y **Wake Lock** para que la
  pantalla no se apague en sesiones largas.
- Las capturas se insertan **después del frame seleccionado** en la tira (no
  siempre al final).

**Persistencia**
- **Autosave con estado honesto**: `Cambios sin guardar` → `Guardando…` →
  `Medios pendientes` → `Guardado`. "Guardado" aparece **sólo** cuando el JSON del
  proyecto y **todos** los blobs que referencia están confirmados en IndexedDB.
- Si una escritura de medios falla (por ejemplo por cuota) aparece `Sin espacio:
  medios sin guardar` con un botón **Reintentar**, y los bytes siguen en memoria.
- La importación, la captura y la sustitución de imagen **esperan** a que el medio
  esté en disco antes de darlo por hecho; si no lo consiguen, lo dicen.
- Al restaurar se verifica **cada** blob de **cada** secuencia (no sólo el primero) y
  se informan los ids y las fotos exactas que faltan.
- **No se puede eliminar el proyecto abierto.** El recolector de blobs tiene en
  cuenta los proyectos guardados, el proyecto en memoria y todo el historial de
  deshacer, de modo que borrar un proyecto no se lleva medios que siguen en uso.
- Formato portátil **`.stmpr`** con integridad real (ver abajo).
- Indicador de uso de almacenamiento y aviso al superar el 75 % de la cuota.

**Exportación**
- Motor preferente **WebCodecs (mediabunny)**: MP4 H.264+AAC o WebM VP9/VP8+Opus,
  con mezcla de audio offline y **validación del contenedor** re-parseando el
  archivo antes de entregarlo. En equipos con encoder por hardware va más rápido que
  tiempo real; no se promete un factor concreto porque depende del navegador y de la
  máquina.
- Conmutador **Incluir audio / Sin audio**. Una exportación muda no exige un
  codificador de audio ni cae al fallback en tiempo real por ese motivo.
- Fallback **MediaRecorder**, marcado en la interfaz como grabación en tiempo real.
- Resoluciones 720p / 1080p / 4K / 1080×1920 (9:16) / 1080×1080 (1:1) y
  **resolución personalizada** (pares, 16–7680, saneada); FPS 6–30; calidades
  Standard/High/Maximum.
- **Ajuste del lienzo** (cover/contain/stretch), **color de fondo** de la
  exportación y **WebM con canal alfa** (VP9, cuando el navegador lo soporta —
  detectado de verdad con `alphaExportAvailable()`, nunca prometido a ciegas).
- **Rango de exportación**: proyecto completo o el área In→Out del timeline.
- **Estimación de memoria** antes de exportar (aviso >800 MB, rechazo >3 GB) y
  **streaming directo a disco** (`showSaveFilePicker` + `StreamTarget`) para no
  retener el archivo entero en RAM.
- PNG del frame actual, secuencia PNG numerada en ZIP y máster de audio WAV.
- Un proyecto vacío **no puede exportar** (nada de segundos negros).

## Compatibilidad de navegadores

| Capacidad | Chrome/Edge recientes | Firefox | Safari 17+ |
| --- | --- | --- | --- |
| Edición, persistencia, chroma, sonido | ✅ | ✅ | ✅ |
| Decodificación de vídeo por asset (WebCodecs) | ✅ | Según códecs | Según versión |
| Exportación WebCodecs (MP4 H.264) | ✅ | Parcial (según códecs) | ✅ (según versión) |
| Fallback MediaRecorder | ✅ (MP4 o WebM) | ✅ (WebM) | ✅ |
| Captura de cámara | ✅ | ✅ | ✅ |

**Probado automáticamente en esta iteración:** Chromium 1234 (Playwright 1.62) en
Windows 10. Las demás columnas reflejan lo que las APIs declaran soportar, no una
ejecución de la suite; si necesitas garantías en Firefox o Safari, ejecuta
`npm run e2e` en esos navegadores antes de confiar en ellas.

La aplicación detecta los encoders reales con `canEncodeVideo/canEncodeAudio` y
muestra el motor activo en el modal de exportación; nunca renombra un contenedor
para fingir otro formato.

## Arquitectura

```
src/
  core/time.ts            Matemática pura: ticks, holds, snapping (con tests)
  state/                  zustand (solo datos serializables), factories, clipOps,
                          sourceRange.ts (rangos de fuente), undo/redo
  media/                  Registro de assets (blobs + LRU por bytes), thumbnails,
                          importación, drawable.ts (dimensiones reales de cualquier
                          fuente) y videoDecoder.ts (decodificación por asset)
  persistence/            Dexie: base de datos, repositorio, cola de medios, autosave
  player/                 Compositor (renderFrame/prepareFrame), motor, visor,
                          MaskOverlay (dibujo de máscaras), TransformOverlay
  timeline/               Timeline multipista, clips, waveforms, trim, marcadores
  capture/                Estudio de cámara (getUserMedia + capabilities + ayudas)
  effects/                Catálogo (50) + renderers procedurales deterministas
  ai-tools/               Chroma, detección de fondo, máscaras (maskRenderer),
                          GrabCut y tracker LK sobre OpenCV.js vendorizado
  audio/                  Síntesis, motor Web Audio, mixGraph (curvas compartidas
                          vivo/exportación), efectos de voz, música paramétrica
  export/                 WebCodecs (mediabunny), MediaRecorder, PNG/ZIP, WAV, .stmpr
  panels/, editor/, ui/   Interfaz
e2e/                      Suite Playwright (fixtures generadas por el propio test)
tests/                    Tests unitarios de la lógica pura y del store
```

Cuatro invariantes que conviene conocer antes de tocar nada:

1. **`renderFrame` es la única fuente visual.** Visor, thumbnails y ambos
   exportadores llaman a la misma función; `prepareFrame(project, t, { exact })`
   espera los medios exactos de ese instante. **`prepareFrame` y `renderFrame` deben
   coincidir en `exact`**: prepararlo en modo vista previa y renderizarlo en modo
   exacto deja vacía la cache de resolución completa y todos los frames exportados
   salen idénticos.
2. **El estado nunca contiene media.** Los píxeles viven en el registro de assets
   (memoria, con LRU por presupuesto de bytes) y en IndexedDB; el estado guarda ids.
3. **Todo tiempo de secuencia se calcula en ticks** (frames expandidos por hold),
   nunca contando fotos.
4. **La duración se deriva del rango de fuente, nunca al revés.** Ver
   `src/state/sourceRange.ts`: `followAsset` y `loop` son explícitos, y todo recorte
   se acota a lo que el medio realmente tiene.

Además: **las dimensiones de cualquier fuente se leen con `drawableSize`**
(`src/media/drawable.ts`), nunca con `.width`. Un `HTMLVideoElement` tiene `.width`
(el atributo HTML) y vale 0 salvo que alguien lo fije — ese fue exactamente el bug
que dejaba el croma sin efecto sobre vídeo.

### Cómo extender

- **Nuevo efecto**: entrada en `src/effects/catalog.ts` + renderer en
  `renderers.ts` (`(ctx, {params, progress, t, w, h, seed})`). Determinismo: usa la
  semilla del clip, nunca `Math.random()`.
- **Nuevo sonido**: función de síntesis + entrada en `SOUND_LIBRARY`
  (`src/audio/library.ts`).
- **Nuevo tipo de clip**: `kind` en `types.ts`, factory, rama en `renderFrame`, y
  reglas de rango en `sourceRange.ts` si tiene medio subyacente.

## Ejecutar Playwright

```bash
npx playwright install chromium   # una vez
npm run e2e
```

Con un Chromium del sistema: `PW_CHROMIUM_PATH=/ruta/a/chrome npm run e2e`.

Las pruebas generan **todas** sus fixtures durante la ejecución: fotos numeradas y
**vídeo real grabado por el propio navegador** (fondo verde, objeto rojo en
movimiento, tono sintético opcional en la pista de audio). No hay ningún binario en
el repositorio.

Para las exportaciones no se comprueba la extensión ni el tamaño: el archivo
descargado se **reabre** y se validan duración, dimensiones, presencia o ausencia de
pista de audio y los píxeles de frames representativos.

| Suite | Cubre |
| --- | --- |
| `e2e/editor.spec.ts` | demo, FPS, importación, tira de frames, persistencia tras recarga, croma en secuencia, split, exportación, captura |
| `e2e/video.spec.ts` | croma sobre vídeo importado, exportación verificada al reabrirla, audio embebido con/sin audio, dos clips del mismo asset con offsets distintos |
| `e2e/ranges.spec.ts` | split + edición de holds sin solapamiento, borrado de frames tras split, clamp del trim |
| `e2e/archive.spec.ts` | roundtrip `.stmpr`, archivo corrupto rechazado, exportación que falla por medio ausente |
| `e2e/editorPro.spec.ts` | pistas dinámicas, multi-selección/copiar/pegar, marcadores, In/Out, panel redimensionable, handles de transformación, keyframes |
| `e2e/masking.spec.ts` | máscara dibujada que recorta píxeles de verdad, GrabCut con matte persistido como blob, tracking del objeto en movimiento con trayectoria verificada |
| `e2e/effects.spec.ts` | efectos nuevos renderizando píxeles distintos de la base, determinismo por semilla |
| `e2e/audio.spec.ts` | grabación de voz con micrófono falso, música paramétrica determinista/editable/en bucle, máster WAV con ducking del modelo |
| `e2e/capture.spec.ts` | histograma/zebras/peaking/áreas seguras activos sin errores, revisión y repetición de la última captura, intervalómetro sin solapes |
| `e2e/exporting.spec.ts` | resolución personalizada + contain (barras reales, no estirado), rango In→Out con la duración exacta, secuencia PNG con resolución y rango, cancelación que libera el pipeline |

## Formato `.stmpr`

Zip con `manifest.json` (formato, versión, proyecto serializado, inventario con
tamaño, MIME y **SHA-256** por archivo, y totales), `blobs/` (medios originales
intactos) y `thumbnails/`.

- **Exportar** falla, nombrando lo que falta, si algún blob referenciado no se puede
  resolver. El manifiesto se escribe al final, después de empaquetar todo.
- **Importar** rechaza rutas peligrosas o duplicadas, más de un manifiesto, más de
  20 000 entradas, entradas de más de 512 MB y un total descomprimido de más de 4 GB
  (zip bomb). Verifica tamaño y SHA-256 de cada entrada, exige que **todos** los
  blobs que el proyecto usa estén presentes, valida el proyecto campo a campo
  (números finitos, FPS admitido, dimensiones razonables, ids únicos, referencias
  resolubles) y **hace rollback** de todo lo escrito si algo falla a mitad.

## Limitaciones conocidas

- **No hay segmentación por modelo (SAM 2).** La especificación la contemplaba con
  GrabCut como alternativa terminada, y GrabCut **es** lo implementado: rodeas al
  sujeto, refinas con trazos y obtienes un matte persistente. Integrar SAM 2
  exigiría distribuir un checkpoint de ~150 MB, contrario al objetivo local-first
  ligero. La decisión está documentada en
  [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).
- El seguimiento de objetos estima **traslación** (dx/dy por frame). No estima
  rotación ni escala del objeto; para eso están los keyframes.
- GrabCut segmenta **el frame actual** y aplica ese matte a todo el clip (o combina
  con la trayectoria del tracking). No re-segmenta frame a frame.
- No hay time-stretch: cambiar la velocidad de un vídeo cambia el tono de su audio.
  El inspector lo avisa en vez de fingir lo contrario.
- La exportación WebCodecs depende de los códecs del navegador; sin encoder, el
  fallback MediaRecorder graba **en tiempo real**. El WebM con canal alfa exige
  VP9 con soporte de alfa (Chromium lo tiene; el modal lo detecta antes de
  ofrecerlo).
- La cámara y el micrófono requieren HTTPS o localhost (política del navegador).
- Los controles de cámara avanzados (exposición, ISO, enfoque…) sólo aparecen si
  `MediaTrackCapabilities` los expone; muchas webcams no exponen ninguno.
- El croma sobre vídeo re-lee píxeles por frame. La vista previa usa un proxy de
  960 px para que sea fluida; la exportación paga el coste completo a propósito.

## Licencias

Ver [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md). Todos los recursos demo,
efectos y sonidos son procedurales y originales.
