import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    target: 'es2022',
    rollupOptions: {
      output: {
        // Split the startup bundle so the app chunk stays under the 400 kB budget.
        // These groups load in parallel on first paint but cache independently, and
        // heavy media libraries (mediabunny, zip.js) stay lazy as before.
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
          }
          return undefined
        },
      },
    },
  },
})
