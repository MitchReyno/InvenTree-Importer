import type { KeyboardEvent } from 'react'

/**
 * Refuses Enter or Space repeating while held, and says whether it did. A control that takes the
 * focus mid-press would otherwise be pressed by the key that moved it there.
 */
export function refuseHeldPress(event: KeyboardEvent): boolean {
  const held = event.repeat && (event.key === 'Enter' || event.key === ' ')
  if (held) {
    event.preventDefault()
  }
  return held
}
