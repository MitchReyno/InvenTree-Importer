import { act, renderHook } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { useUnsaved } from './useUnsaved'

function unsaved(edited = false) {
  const report = vi.fn<(unsaved: boolean) => void>()
  const view = renderHook((now: boolean) => useUnsaved(now, report), { initialProps: edited })
  return { ...view, report }
}

test('a read is told as it starts, and let go once it ends with no edit', () => {
  const { result, report } = unsaved()
  act(() => {
    result.current.setReading(true)
    expect(report).toHaveBeenLastCalledWith(true)
  })
  expect(result.current.reading).toBe(true)
  act(() => result.current.setReading(false))
  expect(report).toHaveBeenLastCalledWith(false)
})

test('an edit cleared in the event that starts a read, or during it, doesn’t let go', () => {
  const { result, report } = unsaved()
  act(() => {
    result.current.setReading(true)
    result.current.tellEdited(false)
  })
  expect(report).toHaveBeenLastCalledWith(true)
  act(() => result.current.tellEdited(false))
  expect(report).toHaveBeenLastCalledWith(true)
})

test('a read that leaves an edit stays unsaved until that is cleared', () => {
  const { result, report, rerender } = unsaved()
  act(() => result.current.setReading(true))
  report.mockClear()
  act(() => {
    result.current.tellEdited(true)
    result.current.setReading(false)
    rerender(true)
  })
  expect(report.mock.calls.flat()).not.toContain(false)
  act(() => result.current.tellEdited(false))
  rerender(false)
  expect(report).toHaveBeenLastCalledWith(false)
})

test('closing during a read lets go', () => {
  const { result, report, unmount } = unsaved()
  act(() => result.current.setReading(true))
  unmount()
  expect(report).toHaveBeenLastCalledWith(false)
})
