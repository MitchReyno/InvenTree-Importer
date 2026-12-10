import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { useSettledZoom } from './useSettledZoom'

afterEach(() => {
  vi.useRealTimers()
})

test('announces only the zoom a wheel or pinch stops at', () => {
  vi.useFakeTimers()
  const { result, rerender } = renderHook(({ zoom }) => useSettledZoom(zoom), {
    initialProps: { zoom: 1 },
  })
  for (const zoom of [1.1, 1.3, 1.6]) {
    rerender({ zoom })
    act(() => {
      vi.advanceTimersByTime(100)
    })
  }
  expect(result.current).toBe(1)
  act(() => {
    vi.advanceTimersByTime(500)
  })
  expect(result.current).toBe(1.6)
})
