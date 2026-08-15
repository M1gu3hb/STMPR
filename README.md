# StopMotion Studio

**Crea escenas. Añade efectos. Da vida a tus figuras.**

Editor de vídeo web especializado en **stop motion**: importas las fotos de tu escena,
eliges los FPS, añades efectos y sonido, y exportas la película. Pensado para alguien
que hoy edita en CapCut — potente por dentro, sencillo por fuera.

Todo se ejecuta en el navegador. No hay backend, ni base de datos, ni login.

---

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
| `npm test` | Tests unitarios (Node test runner) |

---

## Qué funciona de verdad

- **Secuencias stop motion** — varias fotos importadas se convierten en *un* clip de
  secuencia; el orden se respeta con orden natural (`frame2` antes que `frame10`).
- **Control de FPS** (6 / 8 / 12 / 15 / 24) que **retempa** todos los clips de secuencia
  del proyecto en el momento.
- **Reproducción real** con audio sincronizado al reloj del `AudioContext`.
- **Línea de tiempo multicapa** — 3 pistas de vídeo + 2 de audio, arrastrar, mover entre
  pistas, imán a los bordes de otros clips y al playhead, dividir, eliminar, zoom.
- **Efectos** — 30 presets dibujados en canvas (overlay, cámara y post-proceso).
- **Sonidos** — 21 efectos **sintetizados en el navegador**: sin descargas, sin assets y
  sin derechos de autor de terceros. Las formas de onda del timeline son reales.
- **Chroma key** — implementación real en YCbCr con supresión de *spill* y caché por
  frame.
- **Quitar fondo (automático)** — detecta el color dominante del borde del frame y lo
  elimina. Funciona con fondos planos.
- **Texto** con 5 presets, y **transiciones**.
- **Presets de escena** — un clic añade varios efectos y sonidos ya sincronizados.
- **Exportación** — `MediaRecorder` sobre `canvas.captureStream()` + audio. MP4 (H.264)
  en Chrome/Edge/Safari recientes; WebM en el resto.
- **Proyecto demo precargado** — "Batalla Stop Motion", generado localmente.

## Qué es prototipo

- **Seguir objeto (tracking)** — el flujo de 3 pasos está en la UI, sin motor detrás.
- **Segmentación por IA** (rembg / SAM) — hay una costura explícita en
  `src/ai-tools/backgroundRemoval.ts` (`segmentSubject`). No se conecta porque necesita
  GPU o un servicio Python, incompatible con un despliegue estático.

## Limitaciones conocidas

- La exportación es **en tiempo real** (10 s de película ≈ 10 s de grabación): el audio
  no se puede capturar más rápido de lo que suena.
- **Guardar** usa `localStorage` y almacena sólo la estructura del proyecto. Las fotos
  importadas viven en memoria; si un proyecto guardado referencia media que ya no está,
  se descarta y se carga el demo (para no abrir nunca un timeline que no pinta nada).
- Los clips de **vídeo importado** se sincronizan por `currentTime`, con la precisión que
  permite el navegador.
- Desktop first. Por debajo de `lg` se oculta el inspector y por debajo de `md` el panel
  lateral.

---

## Arquitectura

```
src/
  core/time.ts        Matemática pura de tiempo (única parte con tests)
  state/              Store (zustand), tipos, factories de clips, undo/redo
  media/              Registro de assets e importación de archivos
  player/             Compositor de frames + motor de reproducción + visor
  timeline/           Línea de tiempo, clips, waveforms
  effects/            Catálogo de efectos y renderers de canvas
  audio/              Síntesis de sonidos y motor Web Audio
  text/               Presets de texto y dibujado en canvas
  ai-tools/           Chroma key y detección de fondo
  export/             Grabación y modal de exportación
  presets/            Presets de escena
  demo/               Escena demo generada por código
  panels/, editor/, ui/   Interfaz
```

Dos decisiones que conviene conocer antes de tocar nada:

1. **El estado nunca contiene media.** Imágenes decodificadas, `AudioBuffer` y elementos
   `<video>` viven en `src/media/assetRegistry.ts` y se referencian por id. Así el
   undo/redo es barato y no se guardan blobs enormes en el estado.

2. **`renderFrame` es la única fuente de verdad de la imagen.** El visor y el exportador
   llaman a la misma función (`src/player/compositor.ts`), así que lo que se ve es
   exactamente lo que se graba.

### Cómo seguir desarrollando

- **Añadir un efecto**: entrada en `src/effects/catalog.ts` + función en
  `src/effects/renderers.ts`, registrada en `OVERLAY_RENDERERS`, `CAMERA_RENDERERS` o
  `POST_RENDERERS`. No hay que tocar el compositor.
- **Añadir un sonido**: entrada en `SOUND_LIBRARY` (`src/audio/library.ts`) con su
  función de síntesis.
- **Añadir un preset de escena**: entrada en `src/presets/scenePresets.ts`.
- **Sustituir un efecto por uno mejor** (shader, vídeo, sprite): sólo cambia la función
  del renderer; el contrato es `(ctx, { params, progress, t, w, h, seed })`.
- **Conectar segmentación por IA**: implementa `segmentSubject` en
  `src/ai-tools/backgroundRemoval.ts` y llámala desde `RemoveBackgroundSection`.
- **Nuevo tipo de clip**: añade el `kind` en `src/state/types.ts`, una factory en
  `src/state/factories.ts` y su rama en `renderFrame`.

---

## Despliegue

Proyecto Vite estático. `vercel.json` ya trae framework, build y rewrites SPA.
No necesita variables de entorno.
