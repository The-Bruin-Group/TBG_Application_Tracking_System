import React from 'react'
import { isMissingChunk } from '../lib/missingChunk'
import { Card, LoadError } from './ui'

interface Props {
  children: React.ReactNode
  fallback?: React.ReactNode
}

interface State {
  hasError: boolean
  error: Error | null
}

export class ErrorBoundary extends React.Component<Props, State> {
  constructor(props: Props) {
    super(props)
    this.state = { hasError: false, error: null }
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error }
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error('ErrorBoundary caught an error:', error, errorInfo)
  }

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) {
        return this.props.fallback
      }
      // Trying again can't help: React remembers that the import failed. Not
      // automatic, because offline a reload would lose the page altogether.
      if (isMissingChunk(this.state.error)) {
        return (
          <Card>
            <LoadError
              title="Couldn't open this page"
              hint="The site may have just been updated, or you may be offline. Reload to try again."
              action="Reload"
              onRetry={() => window.location.reload()}
            />
          </Card>
        )
      }
      return (
        <div className="flex flex-col items-center justify-center p-8 text-center bg-red-50 text-red-800 rounded-lg border border-red-200" role="alert">
          <h2 className="text-lg font-bold mb-2">Something went wrong</h2>
          <p className="text-sm mb-4">An unexpected error occurred in this component.</p>
          <button
            onClick={() => this.setState({ hasError: false, error: null })}
            className="mt-4 px-4 py-2 bg-red-600 text-white rounded hover:bg-red-700 transition"
          >
            Try again
          </button>
        </div>
      )
    }

    return this.props.children
  }
}
