import { Component, Suspense, type ReactNode } from 'react'
import { Banner } from './ui/status/Banner'
import { Button } from './ui/inputs/Button'
import { ReadState } from './ui/status/ReadState'
import { AppSkeleton } from './AppSkeleton'

type BoundaryProps = {
  /** Resets a previous chunk failure when navigating to another route. */
  routeKey: string
  onRetry: () => void
  onReset?: () => void
  children: ReactNode
}

type BoundaryState = {
  failed: boolean
  failedKey: string | null
}

class ChunkErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { failed: false, failedKey: null }

  static getDerivedStateFromError(): Partial<BoundaryState> {
    return { failed: true }
  }

  componentDidCatch() {
    this.setState({ failed: true, failedKey: this.props.routeKey })
  }

  componentDidUpdate(previous: BoundaryProps) {
    if (this.state.failed && previous.routeKey !== this.props.routeKey) {
      this.setState({ failed: false, failedKey: null })
      this.props.onReset?.()
    }
  }

  componentWillUnmount() {
    if (this.state.failed) {
      this.props.onReset?.()
    }
  }

  private retry = () => {
    this.setState({ failed: false, failedKey: null })
    this.props.onRetry()
  }

  render() {
    if (
      this.state.failed &&
      (this.state.failedKey === null || this.state.failedKey === this.props.routeKey)
    ) {
      return (
        <div role="alert">
          <Banner tone="bad" action={<Button onClick={this.retry}>Retry</Button>}>
            This page could not be loaded. Check your connection and try again.
          </Banner>
        </div>
      )
    }
    return this.props.children
  }
}

/**
 * Route-level Suspense and chunk-failure recovery boundary kept inside the stable app shell,
 * so navigation, guards, scope providers and dirty forms keep their identity across transitions.
 */
export function RouteChunkBoundary({ routeKey, onRetry, onReset, children }: BoundaryProps) {
  return (
    <ChunkErrorBoundary routeKey={routeKey} onRetry={onRetry} onReset={onReset}>
      <Suspense
        fallback={
          <ReadState phase="empty" skeleton={<AppSkeleton />}>
            {null}
          </ReadState>
        }
      >
        {children}
      </Suspense>
    </ChunkErrorBoundary>
  )
}
