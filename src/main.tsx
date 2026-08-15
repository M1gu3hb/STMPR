import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import { App } from './App'
import { useStore } from './state/store.ts'

// Read-only state hook for the E2E suite and debugging from the console.
// Local-first app: there is no secret to leak here.
declare global {
  interface Window {
    __stmprStore: typeof useStore
  }
}
window.__stmprStore = useStore

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
