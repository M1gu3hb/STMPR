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
- Timeline multipista (3 vídeo + 2 audio) con arrastre entre pistas compatibles,
  imán a bordes y playhead, zoom, **trim izquierdo/derecho** y **split (tecla S)**.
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
- 30 efectos procedurales en Canvas 2D (overlay/cámara/post) — vienen de la base
  anterior del proyecto, no son trabajo nuevo de esta iteración.
- **Semilla por clip** (`effectSeed`), persistida: dos clips del mismo efecto ya no
  dibujan el mismo patrón; al dividir, ambas mitades conservan la semilla.
- Sonidos y pistas musicales **sintetizados** con Web Audio — cero samples, cero
  derechos de terceros; las formas de onda del timeline son reales.
- El bucle es una propiedad explícita del clip. Los lechos de música y ambiente se
  crean con bucle activado; el resto suena una vez.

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
- Resoluciones 720p / 1080p / 4K / 1080×1920 (9:16) / 1080×1080 (1:1); FPS 6–30;
  calidades Standard/High/Maximum.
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
  player/                 Compositor (renderFrame/prepareFrame), motor, visor
  timeline/               Timeline multipista, clips, waveforms, trim
  capture/                Estudio de cámara (getUserMedia + onion skin)
  effects/                Catálogo + renderers procedurales deterministas
  audio/                  Síntesis, motor Web Audio, biblioteca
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

- **No hay seguimiento de objetos ni segmentación por modelo.** No están
  implementados y **no aparecen en la interfaz**: la sección "Seguir objeto" era un
  prototipo que sólo mostraba un aviso y ha sido eliminada, igual que el placeholder
  `segmentSubject`. Ambas cosas *sí* son técnicamente posibles en el navegador
  (OpenCV.js, onnxruntime-web servidos desde el mismo origen); simplemente no están
  hechas todavía.
- **No hay máscaras, keyframes, pistas dinámicas, voz grabada, música paramétrica
  ni handles de transformación en el visor.** Ver [AUDIT_STATUS.md](./AUDIT_STATUS.md).
- No hay time-stretch: cambiar la velocidad de un vídeo cambia el tono de su audio.
  El inspector lo avisa en vez de fingir lo contrario.
- La exportación WebCodecs depende de los códecs del navegador; sin encoder, el
  fallback MediaRecorder graba **en tiempo real**.
- La cámara y el micrófono requieren HTTPS o localhost (política del navegador).
- El croma sobre vídeo re-lee píxeles por frame. La vista previa usa un proxy de
  960 px para que sea fluida; la exportación paga el coste completo a propósito.
- El panel de timeline tiene altura fija (264 px) y la tira de frames no está
  virtualizada: con muchos cientos de fotos el desplazamiento se resiente.

## Licencias

Ver [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md). Todos los recursos demo,
efectos y sonidos son procedurales y originales.
