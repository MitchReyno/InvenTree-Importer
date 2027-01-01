import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { deferred } from '#/test/deferred'
import { useSavedValuesRetry } from './useSavedValuesRetry'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

function mount(retry: () => Promise<void>, unavailable = true) {
  return renderHook((props) => useSavedValuesRetry(props.unavailable, props.retry), {
    initialProps: { unavailable, retry },
  })
}

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

it('reads again every five seconds only while saved values can’t be read', async () => {
  const retry = vi.fn(() => Promise.resolve())
  const { rerender } = mount(retry, false)
  await wait(20_000)
  expect(retry).not.toHaveBeenCalled()

  rerender({ unavailable: true, retry })
  await wait(4999)
  expect(retry).not.toHaveBeenCalled()
  await wait(1)
  expect(retry).toHaveBeenCalledTimes(1)
  await wait(5000)
  expect(retry).toHaveBeenCalledTimes(2)

  rerender({ unavailable: false, retry })
  await wait(20_000)
  expect(retry).toHaveBeenCalledTimes(2)
})

it('waits for an attempt to finish before timing the next', async () => {
  const attempt = deferred<void>()
  const retry = vi.fn(() => attempt.promise)
  mount(retry)

  await wait(20_000)
  expect(retry).toHaveBeenCalledTimes(1)

  attempt.resolve(undefined)
  await wait(4999)
  expect(retry).toHaveBeenCalledTimes(1)
  await wait(1)
  expect(retry).toHaveBeenCalledTimes(2)
})

it('uses the latest retry without starting the wait again', async () => {
  const first = vi.fn(() => Promise.resolve())
  const latest = vi.fn(() => Promise.resolve())
  const { rerender } = mount(first)

  await wait(3000)
  rerender({ unavailable: true, retry: latest })
  await wait(2000)
  expect(first).not.toHaveBeenCalled()
  expect(latest).toHaveBeenCalledTimes(1)
})

it('stops when the page goes, even with an attempt under way', async () => {
  const attempt = deferred<void>()
  const retry = vi.fn(() => attempt.promise)
  const { unmount } = mount(retry)
  await wait(5000)

  unmount()
  attempt.resolve(undefined)
  await wait(20_000)
  expect(retry).toHaveBeenCalledTimes(1)
})
