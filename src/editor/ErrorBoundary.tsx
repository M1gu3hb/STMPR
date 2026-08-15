import { Component, type ReactNode } from 'react'

interface State {
  error: Error | null
}

/**
 * Last-resort error boundary: instead of a white page, show what broke and offer a
 * diagnostic download (state only — never the user's media) plus a reload.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  private downloadDiagnostic = () => {
    try {
      const payload = {
        when: new Date().toISOString(),
        error: { message: this.state.error?.message, stack: this.state.error?.stack },
        userAgent: navigator.userAgent,
        // Project structure helps debugging; blobs/media are intentionally excluded.
        note: 'Este diagnóstico no incluye tus fotos, audio ni video.',
      }
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = 'stopmotion-studio-diagnostico.json'
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 2000)
    } catch {
      /* even the diagnostic failed — nothing else to do */
    }
  }

  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 bg-base p-8 text-center">
        <span className="text-3xl">🎬</span>
        <h1 className="text-lg font-semibold text-ink">Algo salió mal</h1>
        <p className="max-w-md text-sm leading-relaxed text-ink-dim">
          La aplicación encontró un error inesperado. Tu último autoguardado está en el
          almacenamiento local del navegador — recargar la página lo restaurará.
        </p>
        <pre className="max-w-lg overflow-auto rounded-lg bg-panel-2 p-3 text-left font-mono text-[11px] text-red-300">
          {this.state.error.message}
        </pre>
        <div className="flex gap-3">
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="rounded-lg bg-gradient-to-r from-accent to-accent-2 px-5 py-2 text-sm font-semibold text-white"
          >
            Recargar
          </button>
          <button
            type="button"
            onClick={this.downloadDiagnostic}
            className="rounded-lg border border-line px-5 py-2 text-sm text-ink-dim hover:text-ink"
          >
            Descargar diagnóstico
          </button>
        </div>
      </div>
    )
  }
}
