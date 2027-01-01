import { useEffect, type RefObject } from 'react'

/** What an operator does first when they start on something else. */
const INTERACTIONS = ['pointerdown', 'keydown', 'wheel'] as const

type Request = {
  /** A link asked for the target and hasn't been answered yet. */
  active: boolean
  /** The target is shown. */
  found: boolean
  /** Whether it is there is known, or can't be, because the read landed or failed. */
  known: boolean
  /** The request was answered, or given up. */
  onSpent?: () => void
}

/**
 * Focuses what a link asked for, once. Focus scrolls it into view, so a request the operator has
 * moved on from is given up rather than answered late.
 */
export function useLinkFocus(
  target: RefObject<HTMLElement | null>,
  { active, found, known, onSpent }: Request,
) {
  useEffect(() => {
    if (!active) {
      return
    }
    if (found || known) {
      // Something settled meanwhile has nowhere to go.
      if (found) {
        target.current?.focus()
      }
      onSpent?.()
      return
    }

    function giveUp() {
      onSpent?.()
    }

    for (const type of INTERACTIONS) {
      document.addEventListener(type, giveUp, { capture: true, passive: true })
    }
    return () => {
      for (const type of INTERACTIONS) {
        document.removeEventListener(type, giveUp, { capture: true })
      }
    }
  }, [target, active, found, known, onSpent])
}
