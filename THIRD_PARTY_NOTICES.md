# Avisos de terceros

StopMotion Studio incluye las siguientes dependencias de código abierto, todas
instaladas por npm y servidas desde el propio build (**sin CDN en producción**).
Ninguna es de código cerrado ni AGPL. Las versiones son las del `package-lock.json`
de este repositorio.

## Dependencias de producción

| Dependencia | Versión | Repositorio | Licencia | Uso en el proyecto |
| --- | --- | --- | --- | --- |
| React / React DOM | 19.2.8 | https://github.com/facebook/react | MIT | Interfaz de usuario |
| zustand | 5.0.15 | https://github.com/pmndrs/zustand | MIT | Estado serializable del editor |
| Dexie.js | 4.4.5 | https://github.com/dexie/Dexie.js | Apache-2.0 | Persistencia local-first en IndexedDB: proyectos, blobs originales, thumbnails |
| @zip.js/zip.js | 2.8.51 | https://github.com/gildas-lormeau/zip.js | BSD-3-Clause | Formato portátil `.stmpr` y exportación de secuencias PNG |
| Mediabunny | 1.54.0 | https://github.com/Vanilagy/mediabunny | MPL-2.0 | **Decodificación** de vídeo y audio importados (`Input`, `CanvasSink`, `AudioBufferSink`) y **exportación** MP4/WebM vía WebCodecs, con multiplexado y validación del contenedor. Se consume como dependencia sin modificar su código interno |
| @dnd-kit/core | 6.3.1 | https://github.com/clauderic/dnd-kit | MIT | Reordenamiento de frames en la tira granular |
| @dnd-kit/sortable | 10.0.0 | https://github.com/clauderic/dnd-kit | MIT | Listas ordenables de la tira de frames |
| @dnd-kit/utilities | 3.2.2 | https://github.com/clauderic/dnd-kit | MIT | Utilidades de transformación para dnd-kit |
| lucide-react | 1.31.0 | https://github.com/lucide-icons/lucide | ISC | Iconografía |
| react-moveable | 0.56.0 | https://github.com/daybrush/moveable | MIT | Handles de transformación directamente sobre el visor (mover, escalar, rotar) |

## Recursos vendidos con el build (`public/vendor/`)

| Recurso | Versión | Origen | Licencia | Detalle |
| --- | --- | --- | --- | --- |
| OpenCV.js | 4.13.0 | https://docs.opencv.org/4.x/opencv.js (build oficial) | Apache-2.0 | Vendorizado en `public/vendor/opencv/opencv-4.13.0.js` (10 964 323 bytes, SHA-256 `63366510248adf3a7eddf3e793dd825404efb7df3749f4d6f8557c7fa4ca8aa0`) y servido **desde el propio origen** — nunca desde CDN en producción. Se carga perezosamente la primera vez que se usa GrabCut o el seguimiento de objetos (`cv.grabCut`, `cv.goodFeaturesToTrack`, `cv.calcOpticalFlowPyrLK`) |

## Dependencias de desarrollo

| Dependencia | Versión | Repositorio | Licencia | Uso |
| --- | --- | --- | --- | --- |
| Vite | 8.2.1 | https://github.com/vitejs/vite | MIT | Build y servidor de desarrollo |
| @vitejs/plugin-react | 6.0.5 | https://github.com/vitejs/vite-plugin-react | MIT | Transformación de React en el build |
| TypeScript | 6.0.3 | https://github.com/microsoft/TypeScript | Apache-2.0 | Tipado estricto |
| Tailwind CSS | 4.3.3 | https://github.com/tailwindlabs/tailwindcss | MIT | Estilos |
| @tailwindcss/vite | 4.3.3 | https://github.com/tailwindlabs/tailwindcss | MIT | Integración de Tailwind con Vite |
| ESLint | 10.8.1 | https://github.com/eslint/eslint | MIT | Lint |
| @eslint/js | 10.0.1 | https://github.com/eslint/eslint | MIT | Configuración base de ESLint |
| typescript-eslint | 8.67.0 | https://github.com/typescript-eslint/typescript-eslint | MIT | Reglas de lint para TypeScript |
| eslint-plugin-react-hooks | 7.1.1 | https://github.com/facebook/react | MIT | Reglas de los hooks de React |
| globals | 17.11.0 | https://github.com/sindresorhus/globals | MIT | Definiciones de globales para ESLint |
| @playwright/test · playwright | 1.62.1 | https://github.com/microsoft/playwright | Apache-2.0 | Pruebas E2E |
| @types/node · @types/react · @types/react-dom | 26.2.0 · 19.2.18 · 19.2.4 | https://github.com/DefinitelyTyped/DefinitelyTyped | MIT | Definiciones de tipos |

## Dependencias evaluadas y **no** incorporadas

Las siguientes bibliotecas estaban autorizadas por la especificación pero se
descartaron con una decisión técnica documentada. No aparecen en `package.json`
ni en el bundle:

| Biblioteca | Licencia | Decisión |
| --- | --- | --- |
| PixiJS | MIT | Descartada: mantener implementaciones duplicadas Canvas 2D + GPU rompería la paridad obligatoria previsualización = exportación. El compositor Canvas 2D **es** la implementación única, usada por el reproductor y por ambos exportadores |
| Tone.js | MIT | Descartada: los efectos de voz y la música paramétrica se sintetizan con Web Audio puro (grafos `OfflineAudioContext` deterministas), que renderiza idéntico en vivo y en la exportación; la gestión de contexto de Tone.js entra en conflicto con la captura de audio del exportador |
| onnxruntime-web + SAM 2 | MIT / Apache-2.0 | No integrada: la especificación contempla GrabCut como alternativa terminada a la segmentación por modelo, y es la implementada. Un checkpoint SAM 2 (~150 MB) contradice el objetivo local-first ligero |

## Recursos

Todos los recursos visuales y sonoros de la aplicación (escena demo, efectos,
sonidos, música) se **generan proceduralmente** con Canvas 2D y Web Audio en el
navegador. No se incluyen samples, fotografías, vídeos, fuentes descargadas ni
material de franquicias de terceros. La tipografía usa la pila de fuentes del
sistema.

Las fixtures de las pruebas E2E (fotos numeradas y vídeo con fondo verde y tono
sintético) también se generan durante la ejecución: el repositorio no contiene
ningún archivo binario de medios.
