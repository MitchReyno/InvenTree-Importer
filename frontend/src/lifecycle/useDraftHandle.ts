import { useCallback, useEffect, useId, useMemo, useRef } from 'react'

import { createDraftHandle, type DraftHandle } from './unsaved-drafts'

/**
 * Registers whether a component holds unsaved input across restores, tolerating StrictMode
 * effect replay while terminally retiring any handle belonging to an unmounted instance.
 */
export function useDraftHandle() {
  const id = useId()
  const handleRef = useRef<DraftHandle | null>(null)
  const presentRef = useRef(false)

  useEffect(() => {
    const existing = handleRef.current
    const active = existing && !existing.isRetired() ? existing : createDraftHandle(id)
    handleRef.current = active
    if (presentRef.current) {
      active.set(true)
    }
    return () => {
      active.retire()
    }
  }, [id])

  const set = useCallback((present: boolean) => {
    presentRef.current = present
    handleRef.current?.set(present)
  }, [])

  const capture = useCallback(() => handleRef.current, [])

  return useMemo(() => ({ set, capture }), [set, capture])
}
