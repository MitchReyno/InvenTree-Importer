import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { stubIntersectionObserver } from '#/test/viewport'
import { useOutOfView } from './useOutOfView'

describe('useOutOfView', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('follows an element out of view and back, saying so just before it returns', () => {
    const { observed, scroll } = stubIntersectionObserver()
    const seen: boolean[] = []
    const hook = renderHook(() => {
      const view = useOutOfView(true, () => seen.push(hook.result.current.outOfView))

      return view
    })
    act(() => hook.result.current.ref(document.createElement('div')))

    expect(hook.result.current.outOfView).toBe(false)
    act(() => scroll(false))
    expect(hook.result.current.outOfView).toBe(true)
    expect(seen).toEqual([])
    act(() => scroll(true))
    expect(hook.result.current.outOfView).toBe(false)
    expect(seen).toEqual([true])
    hook.unmount()
    expect(observed).toEqual([])
  })

  it('is in view while disabled, or where nothing can be observed', () => {
    const { observed, scroll } = stubIntersectionObserver()
    const { rerender, result } = renderHook(({ on }) => useOutOfView(on), {
      initialProps: { on: true },
    })
    act(() => result.current.ref(document.createElement('div')))
    act(() => scroll(false))
    rerender({ on: false })
    expect(result.current.outOfView).toBe(false)
    expect(observed).toEqual([])

    vi.unstubAllGlobals()
    vi.stubGlobal('IntersectionObserver', undefined)
    rerender({ on: true })
    expect(() => act(() => result.current.ref(document.createElement('p')))).not.toThrow()
  })
})
