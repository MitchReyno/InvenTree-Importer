import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useReviewKeyboard } from './useReviewKeyboard'

describe('useReviewKeyboard', () => {
  const shortcuts = {
    next: vi.fn(),
    previous: vi.fn(),
    markReviewed: vi.fn(),
    editQuantity: vi.fn(),
    viewEvidence: vi.fn(),
  }

  /** The shortcuts that ran since the last look. */
  const ran = () => {
    const names = Object.entries(shortcuts)
      .filter(([, action]) => action.mock.calls.length > 0)
      .map(([name]) => name)
    vi.clearAllMocks()

    return names
  }

  const press = (key: string, init: KeyboardEventInit = {}, target: Element = document.body) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
    target.dispatchEvent(event)

    return event
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })
  afterEach(() => document.body.replaceChildren())

  it('runs each key’s shortcut, in either case', () => {
    renderHook(() => useReviewKeyboard(shortcuts, true))

    const run = (key: string) => {
      const { defaultPrevented } = press(key)

      return [...ran(), defaultPrevented]
    }

    expect(['j', 'k', 'r', 'e', 'v', 'J'].map(run)).toEqual([
      ['next', true],
      ['previous', true],
      ['markReviewed', true],
      ['editQuantity', true],
      ['viewEvidence', true],
      ['next', true],
    ])
    expect(run('x')).toEqual([false])
  })

  it('leaves typing, chords and an open dialog alone', () => {
    renderHook(() => useReviewKeyboard(shortcuts, true))
    for (const tag of ['input', 'textarea', 'select']) {
      const field = document.createElement(tag)
      document.body.append(field)
      press('j', {}, field)
    }
    for (const chord of [{ altKey: true }, { ctrlKey: true }, { metaKey: true }]) {
      press('j', chord)
    }
    expect(ran()).toEqual([])

    document.body.innerHTML = '<div data-modal-dialog=""></div>'
    press('j')
    expect(ran()).toEqual([])
    document.body.replaceChildren()
    press('j')
    expect(ran()).toEqual(['next'])
  })

  it('leaves a key something else has handled, and every key while off', () => {
    const { rerender } = renderHook(({ on }) => useReviewKeyboard(shortcuts, on), {
      initialProps: { on: true },
    })
    const handled = document.createElement('div')
    handled.addEventListener('keydown', (event) => event.preventDefault())
    document.body.append(handled)

    press('j', {}, handled)
    expect(ran()).toEqual([])
    rerender({ on: false })
    press('j')
    expect(ran()).toEqual([])
  })
})
