import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { localDayBounds } from './session-list'
import { useLocalDay } from './useLocalDay'

const late = new Date(2026, 11, 31, 23, 59, 50)
const next = localDayBounds(new Date(2027, 0, 1))

beforeEach(() => void vi.useFakeTimers({ now: late }))
afterEach(() => void vi.useRealTimers())

it('useLocalDay moves on at local midnight, once', () => {
  const { result } = renderHook(() => useLocalDay())
  const today = result.current
  expect(today).toEqual(localDayBounds(late))

  act(() => void vi.advanceTimersByTime(9_999))
  expect(result.current).toBe(today)
  act(() => void vi.advanceTimersByTime(1))
  expect(result.current).toEqual(next)
  act(() => void vi.advanceTimersByTime(3_600_000))
  expect(result.current).toEqual(next)
})

it('useLocalDay catches up when a tab that slept past midnight is shown again', () => {
  const { result } = renderHook(() => useLocalDay())
  const today = result.current
  act(() => void document.dispatchEvent(new Event('visibilitychange')))
  expect(result.current).toBe(today)

  // A sleeping tab's clock moves on and its timers don't.
  vi.setSystemTime(new Date(2027, 0, 1, 8))
  act(() => void document.dispatchEvent(new Event('visibilitychange')))
  expect(result.current).toEqual(next)
})

it('useLocalDay still moves on after the clock is set back', () => {
  const { result } = renderHook(() => useLocalDay())
  const today = result.current
  vi.setSystemTime(new Date(2026, 11, 31, 23, 50))
  act(() => void vi.advanceTimersByTime(10_000))
  expect(result.current).toBe(today)
  act(() => void vi.advanceTimersByTime(600_000))
  expect(result.current).toEqual(next)
})
