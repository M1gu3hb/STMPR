import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import { App } from './App'
import { useStore } from './state/store.ts'

declare global {
  interface Window {
    __stmprStore: typeof useStore
  }
}

/**
 * Read-only state hook for debugging and the E2E suite. Not exposed to regular
 * production visitors: only in dev builds, or when the E2E harness sets the flag
 * (Playwright does it via addInitScript before the page loads).
 */
function e2eFlagSet(): boolean {
  try {
    return localStorage.getItem('stmpr.e2e') === '1'
  } catch {
    return false
  }
}

if (import.meta.env.DEV || e2eFlagSet()) {
  window.__stmprStore = useStore
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
