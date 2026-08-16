import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    target: 'es2022',
    rollupOptions: {
      output: {
        // Split the startup bundle so every eager chunk stays under the 400 kB
        // budget (verify against the scripts referenced by dist/index.html).
        // Heavy media libraries stay OUT of the startup graph entirely:
        // mediabunny (~650 kB, demuxer/muxer — triggers Vite's 500 kB warning but
        // is a lazy monolith that cannot be split further), zip.js and OpenCV.js
        // all load on first use.
        manualChunks(id: string) {
          if (id.includes('node_modules')) {
            if (id.includes('react-dom') || id.includes('/react/') || id.includes('scheduler')) {
              return 'react-vendor'
            }
            if (id.includes('dexie')) return 'dexie'
            if (id.includes('@dnd-kit')) return 'dnd-kit'
            if (id.includes('react-moveable') || id.includes('@daybrush') || id.includes('@scena')) {
              return 'moveable'
            }
            if (id.includes('mediabunny')) return 'mediabunny'
          }
          return undefined
        },
      },
    },
  },
})
