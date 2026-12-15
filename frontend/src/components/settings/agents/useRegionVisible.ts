import { useEffect, useState } from 'react'

import type { AgentSubsectionId } from '#/navigation/app-route'

import { subsectionHeadingId } from './AgentSubsection'

/**
 * Tracks whether a Settings › Agents subsection is currently visible in the viewport or
 * directly targeted by the route. Observes the actual rendered section element with
 * IntersectionObserver so scrolling and tall viewports with several visible sections work.
 */
export function useRegionVisible(
  id: AgentSubsectionId,
  activeSubsection: AgentSubsectionId | undefined,
  /** Re-attaches when loading swaps the placeholder section for the real form. */
  layoutKey: boolean,
): boolean {
  const directActive = activeSubsection === id
  const hasObserver = typeof IntersectionObserver !== 'undefined'
  const [intersecting, setIntersecting] = useState(false)

  useEffect(() => {
    if (!hasObserver) {
      return
    }
    const heading = document.getElementById(subsectionHeadingId(id))
    const target = heading?.closest('section') ?? heading
    if (!target) {
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries.at(-1)
        if (entry) {
          setIntersecting(entry.isIntersecting)
        }
      },
      { threshold: 0 },
    )
    observer.observe(target)
    return () => {
      observer.disconnect()
      setIntersecting(false)
    }
  }, [hasObserver, id, layoutKey])

  if (!hasObserver) {
    return activeSubsection === undefined || directActive
  }
  return directActive || intersecting
}
