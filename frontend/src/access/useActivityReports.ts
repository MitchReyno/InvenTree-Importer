import { useEffect } from 'react'
import { sessionClient } from '@invimport/contracts/client'
import { sendToIntake } from '#/lifecycle/write-gate'

/** Far under the 12 hours a session lasts without use, and rare enough not to matter. */
export const ACTIVITY_INTERVAL_MS = 5 * 60_000

/**
 * Tells the server the operator used the page, which keeps their session. Only the pointer and
 * keyboard count: a page left open keeps reading by itself.
 */
export function useActivityReports(csrfToken: string | null) {
  useEffect(() => {
    if (csrfToken === null) {
      return
    }
    let reportedAt = -Infinity

    function used() {
      if (Date.now() - reportedAt < ACTIVITY_INTERVAL_MS) {
        return
      }
      reportedAt = Date.now()
      // A lost report costs nothing: the next one is minutes away, and any refusal shows on reads.
      void sessionClient(location.origin, csrfToken, sendToIntake)
        .active()
        .catch(() => undefined)
    }

    const options = { capture: true, passive: true }
    addEventListener('pointerdown', used, options)
    addEventListener('keydown', used, options)
    return () => {
      removeEventListener('pointerdown', used, options)
      removeEventListener('keydown', used, options)
    }
  }, [csrfToken])
}
