import { fireEvent, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useLinkFocus } from './useLinkFocus'

describe('useLinkFocus', () => {
  afterEach(() => document.body.replaceChildren())

  /** A link's request for a button on the page. */
  function ask(initial: { active?: boolean; found: boolean; known: boolean }) {
    const button = document.body.appendChild(document.createElement('button'))
    const onSpent = vi.fn()
    const view = renderHook(
      (now: typeof initial) =>
        useLinkFocus({ current: button }, { active: now.active ?? true, ...now, onSpent }),
      { initialProps: initial },
    )
    return { ...view, button, onSpent }
  }

  it('focuses the target once it shows', () => {
    const { rerender, button, onSpent } = ask({ found: false, known: false })
    expect(onSpent).not.toHaveBeenCalled()
    rerender({ found: true, known: false })
    expect(button).toHaveFocus()
    expect(onSpent).toHaveBeenCalled()
  })

  it('gives up when a read shows no target', () => {
    const { button, onSpent } = ask({ found: false, known: true })
    expect(button).not.toHaveFocus()
    expect(onSpent).toHaveBeenCalledOnce()
  })

  it.each(['pointerDown', 'keyDown', 'wheel'] as const)('gives up on a %s', (event) => {
    const { button, onSpent } = ask({ found: false, known: false })
    fireEvent[event](document.body)
    expect(onSpent).toHaveBeenCalled()
    expect(button).not.toHaveFocus()
  })

  it('does nothing without a request, or once it has gone', () => {
    const { unmount, onSpent } = ask({ active: false, found: true, known: true })
    fireEvent.keyDown(document.body)
    unmount()
    const pending = ask({ found: false, known: false })
    pending.unmount()
    fireEvent.keyDown(document.body)
    expect(onSpent).not.toHaveBeenCalled()
    expect(pending.onSpent).not.toHaveBeenCalled()
  })
})
