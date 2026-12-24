import { act, renderHook } from '@testing-library/react'
import type { KeyboardEvent } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useRovingFocus } from './useRovingFocus'

const IDS = ['a', 'b', 'c']

describe('useRovingFocus', () => {
  afterEach(() => document.body.replaceChildren())

  /** The group's buttons on the page, wired as its component wires them. */
  function group(selected?: string) {
    const hook = renderHook(({ ids }) => useRovingFocus(ids, selected), {
      initialProps: { ids: IDS },
    })
    for (const id of IDS) {
      const button = document.createElement('button')
      button.id = id
      button.addEventListener('focus', () => act(() => hook.result.current(id).onFocus()))
      document.body.append(button)
      hook.result.current(id).ref(button)
    }

    const press = (key: string) => {
      const event = { key, preventDefault: vi.fn() }
      const from = document.activeElement?.id ?? ''
      hook.result.current(from).onKeyDown(event as unknown as KeyboardEvent<HTMLButtonElement>)

      return [document.activeElement?.id, event.preventDefault.mock.calls.length]
    }

    const stops = (ids = IDS) => ids.filter((id) => hook.result.current(id).tabIndex === 0)

    return { ...hook, press, stops }
  }

  it('has one tab stop: the selected option, or the first', () => {
    expect(group('b').stops()).toEqual(['b'])
    expect(group().stops()).toEqual(['a'])
    expect(group('gone').stops()).toEqual(['a'])
  })

  it('moves by key, round either end, and takes the tab stop along', () => {
    const { press, stops } = group('a')
    document.getElementById('a')!.focus()

    expect(press('ArrowRight')).toEqual(['b', 1])
    expect(press('ArrowDown')).toEqual(['c', 1])
    expect(stops()).toEqual(['c'])
    expect(press('ArrowRight')).toEqual(['a', 1])
    expect(press('ArrowLeft')).toEqual(['c', 1])
    expect(press('ArrowUp')).toEqual(['b', 1])
    expect(press('Home')).toEqual(['a', 1])
    expect(press('End')).toEqual(['c', 1])
    expect(press('Enter')).toEqual(['c', 0])
  })

  it('goes back to the selected option when the focused one leaves', () => {
    const { rerender, result, stops } = group('a')
    document.getElementById('c')!.focus()
    expect(stops()).toEqual(['c'])
    result.current('c').ref(null)
    rerender({ ids: ['a', 'b'] })

    expect(stops(['a', 'b'])).toEqual(['a'])
  })
})
