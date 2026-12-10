import { useEffect, useState } from 'react'

/** How long a zoom must hold before it is announced. */
const SETTLE_MS = 500

/**
 * The zoom once it has held still, for a live region: a wheel or pinch passes through dozens of
 * zooms, and a screen reader should hear only where it stops.
 */
export function useSettledZoom(zoom: number): number {
  const [settled, setSettled] = useState(zoom)

  // Synchronizes with a timer, so only a zoom that holds for SETTLE_MS is announced.
  useEffect(() => {
    const timer = setTimeout(() => setSettled(zoom), SETTLE_MS)
    return () => clearTimeout(timer)
  }, [zoom])

  return settled
}
