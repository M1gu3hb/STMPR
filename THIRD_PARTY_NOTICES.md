# Avisos de terceros

StopMotion Studio incluye las siguientes dependencias de código abierto, todas
instaladas y servidas desde el propio build (sin CDN en producción). Ninguna es de
código cerrado ni AGPL.

## Dependencias de producción

| Dependencia | Repositorio | Licencia | Uso en el proyecto |
| --- | --- | --- | --- |
| React / React DOM | https://github.com/facebook/react | MIT | Interfaz de usuario |
| zustand | https://github.com/pmndrs/zustand | MIT | Estado serializable del editor |
| Dexie.js | https://github.com/dexie/Dexie.js | Apache-2.0 | Persistencia local-first en IndexedDB: proyectos, blobs originales, thumbnails |
| @zip.js/zip.js | https://github.com/gildas-lormeau/zip.js | BSD-3-Clause | Formato portátil `.stmpr` y exportación de secuencias PNG |
| Mediabunny | https://github.com/Vanilagy/mediabunny | MPL-2.0 | Exportación MP4/WebM vía WebCodecs, multiplexado y validación del contenedor. Se consume como dependencia sin modificar su código interno |
| @dnd-kit/core, @dnd-kit/sortable, @dnd-kit/utilities | https://github.com/clauderic/dnd-kit | MIT | Reordenamiento de frames en la tira granular (multi-selección incluida) |
| lucide-react | https://github.com/lucide-icons/lucide | ISC | Iconografía |

## Dependencias de desarrollo

| Dependencia | Repositorio | Licencia | Uso |
| --- | --- | --- | --- |
| Vite | https://github.com/vitejs/vite | MIT | Build y servidor de desarrollo |
| TypeScript | https://github.com/microsoft/TypeScript | Apache-2.0 | Tipado estricto |
| Tailwind CSS | https://github.com/tailwindlabs/tailwindcss | MIT | Estilos |
| ESLint + typescript-eslint | https://github.com/eslint/eslint | MIT | Lint |
| @playwright/test | https://github.com/microsoft/playwright | Apache-2.0 | Pruebas E2E |

## Recursos

Todos los recursos visuales y sonoros de la aplicación (escena demo, efectos,
sonidos, música) se **generan proceduralmente** con Canvas 2D y Web Audio en el
navegador. No se incluyen samples, fotografías, vídeos, fuentes descargadas ni
material de franquicias de terceros. La tipografía usa la pila de fuentes del
sistema.
