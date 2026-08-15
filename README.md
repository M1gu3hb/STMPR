# StopMotion Studio

**Crea escenas. Añade efectos. Da vida a tus figuras.**

Estudio web **local-first** para crear vídeos de stop motion con figuras, juguetes,
miniaturas y dioramas: captura con cámara, editor granular de fotogramas, timeline
multipista, pantalla verde real, efectos de acción procedurales, sonido sintetizado y
exportación MP4/WebM — todo dentro del navegador, sin backend, sin cuentas y sin
enviar un solo byte de tus medios a ningún servidor.

## Privacidad

Todo se procesa **localmente en tu navegador**. Las fotos, vídeos, audio y proyectos
se guardan en IndexedDB de tu equipo y nunca se suben a ningún servicio. No hay
cuentas, ni analítica, ni llamadas de red durante el uso normal. El botón "Proteger
datos" pide al navegador (`navigator.storage.persist()`) que no borre tu
almacenamiento si necesita espacio.

## Arranque rápido

```bash
npm install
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
  imagen. La duración del clip es siempre `sum(holds) / fps / velocidad`.
- Control de FPS (6/8/12/15/24) que **retempa el proyecto completo**: duraciones,
  inicios de clips y beats de efectos/sonido escalan coherentemente.
- **Estudio de captura** con la cámara del equipo: selección de dispositivo y
  resolución, onion skin ×1/×2, cuadrícula 3×3 con centro, cuenta regresiva
  0/2/5/10 s, intervalómetro, espejo solo-preview, sonido de obturador y captura
  con barra espaciadora. Requiere HTTPS o localhost.

**Edición**
- Timeline multipista (3 vídeo + 2 audio) con arrastre entre pistas compatibles,
  imán a bordes y playhead, zoom, **trim izquierdo/derecho** y **split (tecla S)**
  con semántica real de fuente: la mitad derecha continúa exactamente donde quedó
  la izquierda (ticks para secuencias, segundos para vídeo/audio, fase para
  efectos).
- Inspector contextual con transformación (posición, escala, rotación, opacidad),
  velocidad, volumen y fades.
- Deshacer/rehacer (60 niveles); los arrastres consolidan en una sola acción.
- Atajos: Espacio reproduce · ←/→ frame a frame (cuantizado a la rejilla) ·
  S divide · Supr elimina · Ctrl+Z/Ctrl+Shift+Z · Ctrl+D duplica · Home al inicio.

**Pantalla verde y fondo**
- Chroma key real en **YCbCr** con supresión de spill, presets verde/azul/blanco/
  negro, **cuentagotas sobre la vista previa**, tolerancia, suavizado e intensidad.
  Cache por (frame, parámetros); funciona también sobre vídeo sin congelar frames.
- "Quitar fondo" automático por detección del color dominante del borde — honesto:
  funciona con fondos planos y lo dice; la segmentación por modelo queda como
  costura documentada (`segmentSubject`).

**Efectos y sonido**
- 30 efectos procedurales en Canvas 2D (overlay/cámara/post) con semilla
  determinística: mismo tiempo + misma semilla = mismo frame en preview y export.
- 21 sonidos y 2 pistas musicales **sintetizados** con Web Audio — cero samples,
  cero derechos de terceros; las formas de onda del timeline son reales.
- Presets de escena de un clic (efectos + sonido ya sincronizados).

**Persistencia**
- **Autosave** con indicador veraz (Guardando…/Guardado/Error) sobre IndexedDB
  (Dexie): estructura del proyecto + blobs originales + thumbnails.
- Restauración completa al recargar; pantalla de proyectos (abrir, duplicar,
  renombrar, eliminar con confirmación y recolección de blobs huérfanos).
- Formato portátil **`.stmpr`** (zip con manifiesto validado): exporta e importa
  proyectos completos con sus medios, con progreso y límites de seguridad.
- Indicador de uso de almacenamiento y aviso al superar el 75 % de la cuota.

**Exportación**
- Motor preferente **WebCodecs (mediabunny)**: MP4 H.264+AAC o WebM VP9/VP8+Opus,
  más rápido que tiempo real, con mezcla de audio offline y **validación del
  contenedor** re-parseando el archivo antes de entregarlo.
- Fallback **MediaRecorder** en tiempo real cuando no hay encoder WebCodecs.
- Resoluciones 720p / 1080p / 4K / 1080×1920 (9:16) / 1080×1080 (1:1); FPS 6–30;
  calidades Standard/High/Maximum (12/16/25 Mbps de referencia a 1080p).
- PNG del frame actual, secuencia PNG numerada en ZIP y máster de audio WAV.
- Un proyecto vacío **no puede exportar** (nada de segundos negros).

## Compatibilidad de navegadores

| Capacidad | Chrome/Edge recientes | Firefox | Safari 17+ |
| --- | --- | --- | --- |
| Edición, persistencia, chroma, sonido | ✅ | ✅ | ✅ |
| Exportación WebCodecs (MP4 H.264) | ✅ | Parcial (según códecs) | ✅ (según versión) |
| Fallback MediaRecorder | ✅ (MP4 o WebM) | ✅ (WebM) | ✅ |
| Captura de cámara | ✅ | ✅ | ✅ |

La aplicación detecta los encoders reales con `canEncodeVideo/canEncodeAudio` y
muestra el motor activo en el modal de exportación; nunca renombra un contenedor
para fingir otro formato.

## Arquitectura

```
src/
  core/time.ts            Matemática pura: ticks, holds, offsets, snapping (con tests)
  state/                  zustand (solo datos serializables), factories, clipOps, undo/redo
  media/                  Registro de assets (blobs + LRU por bytes), thumbnails, importación
  persistence/            Dexie: base de datos, repositorio, autosave, migraciones, ajustes
  player/                 Compositor (renderFrame/prepareFrame), motor, visor, cuentagotas
  timeline/               Timeline multipista, clips, waveforms, trim
  capture/                Estudio de cámara (getUserMedia + onion skin)
  effects/                Catálogo + renderers procedurales deterministas
  audio/                  Síntesis, motor Web Audio, biblioteca
  export/                 WebCodecs (mediabunny), MediaRecorder, PNG/ZIP, WAV, .stmpr
  panels/, editor/, ui/   Interfaz
e2e/                      Suite Playwright (fixtures generadas por el propio test)
tests/                    Tests unitarios de la lógica pura y del store
```

Tres invariantes que conviene conocer antes de tocar nada:

1. **`renderFrame` es la única fuente visual.** Visor, thumbnails y ambos
   exportadores llaman a la misma función; `prepareFrame(project, t)` espera los
   medios exactos de ese instante (decodificación de stills, seek preciso de vídeo).
2. **El estado nunca contiene media.** Los píxeles viven en el registro de assets
   (memoria, con LRU por presupuesto de bytes) y en IndexedDB; el estado guarda ids.
3. **Todo tiempo de secuencia se calcula en ticks** (frames expandidos por hold),
   nunca contando fotos: así split, trim, velocidad y FPS componen sin sorpresas.

### Cómo extender

- **Nuevo efecto**: entrada en `src/effects/catalog.ts` + renderer en
  `renderers.ts` (`(ctx, {params, progress, t, w, h, seed})`). Determinismo: usa la
  semilla, nunca `Math.random()`.
- **Nuevo sonido**: función de síntesis + entrada en `SOUND_LIBRARY`
  (`src/audio/library.ts`).
- **Nuevo tipo de clip**: `kind` en `types.ts`, factory, rama en `renderFrame`, y
  reglas de fuente en `clipOps.ts`/`splitSourceOffsets` si tiene medio subyacente.
- **Segmentación por IA**: implementa `segmentSubject` en
  `src/ai-tools/backgroundRemoval.ts`; la UI ya degrada con honestidad.

## Ejecutar Playwright

```bash
npx playwright install chromium   # una vez
npm run e2e
```

Con un Chromium del sistema: `PW_CHROMIUM_PATH=/ruta/a/chrome npm run e2e`.
Las pruebas generan sus propias fixtures (fotos numeradas sobre fondo verde) y
verifican los flujos críticos: reproducción, retiming de FPS, importación,
edición granular, persistencia tras recarga, chroma, split con offsets,
exportación real con descarga y captura con la cámara falsa de Chromium.

## Formato `.stmpr`

Zip con `manifest.json` (formato, versión, proyecto serializado, inventario con
tamaños y MIME), `blobs/` (medios originales intactos) y `thumbnails/`. La
importación valida formato y versión, impone límites de tamaño, rechaza rutas
peligrosas y reasigna todos los ids para no colisionar con proyectos existentes.

## Limitaciones conocidas (impuestas por la plataforma)

- La exportación WebCodecs depende de los códecs del navegador; sin encoder, el
  fallback MediaRecorder graba **en tiempo real**.
- La cámara y el micrófono requieren HTTPS o localhost (política del navegador).
- El chroma sobre vídeo re-lee píxeles por frame (CPU); en equipos modestos
  conviene aplicar el croma y previsualizar a zoom normal.
- El seguimiento de objetos y la segmentación por modelo (rembg/SAM) no están
  conectados: exigen GPU o servicio externo, incompatible con una app estática
  100 % local. La UI lo comunica en lugar de simularlo.

## Licencias

Ver [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md). Todos los recursos demo,
efectos y sonidos son procedurales y originales.
