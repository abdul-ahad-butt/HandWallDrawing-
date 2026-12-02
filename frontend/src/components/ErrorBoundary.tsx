import React from 'react'
import { RotateCcw, AlertTriangle } from 'lucide-react'

interface ErrorBoundaryState {
  hasError: boolean
  errorMessage: string
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props)
    this.state = { hasError: false, errorMessage: '' }
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'Unexpected rendering error occurred.',
    }
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('HandWall ErrorBoundary caught:', error, info)
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="fixed inset-0 bg-obsidian text-primary-text flex items-center justify-center p-4">
          <div className="glass-panel max-w-md w-full p-6 flex flex-col items-center text-center gap-4 border border-red-400/25">
            <div className="w-12 h-12 rounded-2xl bg-red-500/15 border border-red-400/30 flex items-center justify-center">
              <AlertTriangle className="text-red-400" size={24} />
            </div>
            <div>
              <h1 className="font-display font-bold text-lg text-primary-text mb-1">
                HandWall Paused Safely
              </h1>
              <p className="font-sans text-xs text-muted-slate leading-relaxed">
                Graphics or camera encountered an unexpected issue on this browser. Reloading restores your session cleanly.
              </p>
              {this.state.errorMessage && (
                <p className="mt-2 font-mono text-[11px] text-red-300/90 bg-black/40 rounded-lg px-3 py-1.5 break-words">
                  {this.state.errorMessage}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="w-full min-h-[44px] rounded-xl bg-cyan-500/20 border border-neon-cyan/50 text-neon-cyan font-sans text-sm font-semibold hover:bg-cyan-500/30 transition-all flex items-center justify-center gap-2"
            >
              <RotateCcw size={16} /> Reload HandWall
            </button>
          </div>
        </div>
      )
    }

    return this.props.children
  }
}
