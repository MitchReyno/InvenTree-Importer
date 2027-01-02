import { useCallback, useRef, type RefObject } from 'react'

/**
 * Moves focus to `next` after a press that removes its own button, which would leave it on the
 * page's body. Focus the operator has moved since stays where it is.
 */
export function focusAfter(pressed: HTMLElement, next: HTMLElement | null) {
  const { activeElement } = document
  if (activeElement === pressed || activeElement === document.body) {
    next?.focus()
  }
}

/**
 * For a section that can go while focus is in it: focus then moves to `next`, unless that goes too.
 * Give `ref` to the section; `section` is it while it is shown.
 */
export function useFocusOnLeaving(next: RefObject<HTMLElement | null>) {
  const section = useRef<HTMLElement>(null)
  const ref = useCallback(
    (node: HTMLElement | null) => {
      section.current = node
      return () => {
        section.current = null
        if (node?.contains(document.activeElement)) {
          next.current?.focus()
        }
      }
    },
    [next],
  )
  return { ref, section }
}
