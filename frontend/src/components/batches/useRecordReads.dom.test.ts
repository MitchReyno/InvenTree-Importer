import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { deferred } from '#/test/deferred'
import { batch, id } from '#/test/records-stage'
import { RECORD_READ_LIMIT_MS, useHeldBatch, useRecordReads, withinLimit } from './useRecordReads'

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

function show() {
  const view = renderHook(({ holds }) => useRecordReads(holds), { initialProps: { holds: true } })
  const done = vi.fn()
  return {
    ...view,
    done,
    read: () => {
      const slow = deferred<string>()
      act(() => {
        view.result.current.track(slow.promise).catch(() => {})
      })
      return slow
    },
    wait: () => act(async () => void view.result.current.ended().then(done)),
  }
}

test('overlapping reads hold the page until the last has answered or failed', async () => {
  const { result, read, wait, done } = show()
  const first = read()
  const second = read()
  await wait()
  await act(async () => first.resolve('read'))
  expect(result.current.held).toBe(true)
  expect(done).not.toHaveBeenCalled()
  await act(async () => second.reject(new Error('inventory_unavailable')))
  expect(result.current.held).toBe(false)
  expect(done).toHaveBeenCalledOnce()
})

test('the caller acts on its answer before the page is let go', async () => {
  const { result } = show()
  const slow = deferred<string>()
  const order: string[] = []
  await act(async () => {
    void (async () => {
      await result.current.track(slow.promise)
      order.push('chosen')
    })()
    void result.current.ended().then(() => order.push('let go'))
    slow.resolve('read')
  })
  expect(order).toEqual(['chosen', 'let go'])
})

test.each([
  [
    'leaving for a page that replaces nothing',
    (view: ReturnType<typeof show>) => view.rerender({ holds: false }),
  ],
  ['leaving the batch', (view: ReturnType<typeof show>) => view.unmount()],
])('%s ends a wait', async (_how, leave) => {
  const view = show()
  view.read()
  await view.wait()
  expect(view.done).not.toHaveBeenCalled()
  await act(async () => leave(view))
  expect(view.done).toHaveBeenCalledOnce()
})

test('a read that never answers fails at the limit', async () => {
  const failed = vi.fn()
  void withinLimit(new Promise(() => {})).catch(failed)
  await vi.advanceTimersByTimeAsync(RECORD_READ_LIMIT_MS - 1)
  expect(failed).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(failed).toHaveBeenCalledOnce()
})

test('a held batch stays as it was but for the records read since, then catches up', () => {
  const [first, ...rest] = batch.observations
  const before = { ...batch, observations: rest }
  const after = { ...batch, revision: '8', observations: [...rest, { ...first, id: id(3000) }] }
  const { result, rerender } = renderHook(({ latest, held }) => useHeldBatch(latest, held), {
    initialProps: { latest: before, held: true },
  })
  rerender({ latest: after, held: true })
  expect(result.current).toEqual({ ...after, revision: '7' })
  rerender({ latest: after, held: false })
  expect(result.current).toBe(after)
})
