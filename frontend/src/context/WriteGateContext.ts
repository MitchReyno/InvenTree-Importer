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
