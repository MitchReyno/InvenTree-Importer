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
