import { act, renderHook } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { useDirtySources } from './useDirtySources'

test('a replaced parent callback hears the current dirty state, not a false clean', () => {
  const first = vi.fn()
  const second = vi.fn()
  const { result, rerender, unmount } = renderHook(({ notify }) => useDirtySources(notify), {
    initialProps: { notify: first },
  })
  act(() => result.current.forSource('upload')(true))
  rerender({ notify: second })
  expect(first.mock.calls).toEqual([[false], [true]])
  expect(second).toHaveBeenLastCalledWith(true)
  expect(result.current.isDirty('upload')).toBe(true)
  unmount()
  expect(second).toHaveBeenLastCalledWith(false)
})

test('a form let go of has no more say, and the one that replaces it has', () => {
  const notify = vi.fn()
  const { result, unmount } = renderHook(() => useDirtySources(notify))
  const old = result.current.forSource('fetch')
  act(() => old(true))
  act(() => result.current.clear())
  act(() => old(true))
  expect(result.current.dirty).toBe(false)
  const next = result.current.forSource('fetch')
  act(() => next(true))
  expect(result.current.dirty).toBe(true)
  unmount()
  next(true)
  expect(notify).toHaveBeenLastCalledWith(false)
})

test('every source can be let go of at once', () => {
  const notify = vi.fn()
  const { result } = renderHook(() => useDirtySources(notify))
  act(() => {
    result.current.forSource('name')(true)
    result.current.forSource('tags')(true)
  })
  act(() => result.current.clear())
  expect(result.current.dirty).toBe(false)
  expect(result.current.isDirty('name')).toBe(false)
  expect(notify).toHaveBeenLastCalledWith(false)
})
