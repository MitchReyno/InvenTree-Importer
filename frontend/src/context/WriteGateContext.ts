import { createContext, useContext, useSyncExternalStore } from 'react'

import type { WriteBlock, WriteGate } from '#/lifecycle/write-gate'

/** The page's write latch, created by `App` above every scope; absent outside the app shell. */
export const WriteGateContext = createContext<WriteGate | undefined>(undefined)

export function useWriteGate() {
  return useContext(WriteGateContext)
}

const noBlock = () => () => undefined

/** Why this page may no longer write, following the latch; null while writes are allowed. */
export function useWritesBlocked(): WriteBlock | null {
  const gate = useWriteGate()

  return useSyncExternalStore(gate?.subscribe ?? noBlock, () => gate?.blocked() ?? null)
}

export type BoundaryHandoff = {
  state: 'reading' | 'failed' | 'read'
  onRetry: () => void
  onLoad: () => void
}

/**
 * Actions for discarding kept input and adopting a restored history. Rendered inside
 * `WritesBlockedNotice`, so both the page banner and any open modal above `<main>` offer them.
 */
export const BoundaryHandoffContext = createContext<BoundaryHandoff | null>(null)

export function useBoundaryHandoff() {
  return useContext(BoundaryHandoffContext)
}
