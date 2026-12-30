import { act, render } from '@testing-library/react'
import { useQuery } from '@tanstack/react-query'
import { IntakeRequestError } from '@invimport/contracts/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import { fixtureScope } from '#/test/render'
import { createServerQueryClient } from './client'
import { serverQueryKey } from './scope'
import { RETRY_WAITS_MS, useFailedReadRetry } from './useFailedReadRetry'

const BATCH = '10000000-0000-4000-8000-000000000001'
const OTHER = '10000000-0000-4000-8000-000000000002'
const OWN = serverQueryKey(fixtureScope, 'capture', BATCH)
const UNREACHABLE = new Error('server_unreachable')

let hidden = false
let online = true

beforeEach(() => {
  vi.useFakeTimers()
  hidden = false
  online = true
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() =>
    hidden ? 'hidden' : 'visible',
  )
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

/** One read of a batch on screen, under the page's retry. */
async function show(
  read: () => Promise<unknown>,
  {
    batchId = BATCH,
    meta,
    refetchInterval,
    own = vi.fn(async () => undefined),
  }: {
    batchId?: string
    meta?: { liveReconcile: false }
    refetchInterval?: number
    own?: () => Promise<unknown>
  } = {},
) {
  const cache = createServerQueryClient()
  const queryKey = serverQueryKey(fixtureScope, 'manual', batchId)

  function Page() {
    useFailedReadRetry(BATCH, { queryKey: OWN, read: own })
    useQuery({ queryKey, queryFn: read, meta, refetchInterval })
    return null
  }

  const page = render(
    <ServerStateProvider scope={fixtureScope} client={cache}>
      <Page />
    </ServerStateProvider>,
  )
  await wait(0)
  return { ...page, cache, queryKey }
}

const failing = (error: unknown = UNREACHABLE) =>
  vi.fn<() => Promise<unknown>>(() => Promise.reject(error))

test('a failed read is tried again after longer and longer waits', async () => {
  const read = failing()
  await show(read)
  expect(read).toHaveBeenCalledTimes(1)
  let calls = 1
  for (const ms of [...RETRY_WAITS_MS, 60_000]) {
    await wait(ms - 1)
    expect(read, `before ${ms}`).toHaveBeenCalledTimes(calls)
    await wait(1)
    calls += 1
    expect(read, `after ${ms}`).toHaveBeenCalledTimes(calls)
  }
})

test('a read that works again is left alone, and its next failure waits the shortest time', async () => {
  const read = failing()
  const { cache, queryKey } = await show(read)
  await wait(5_000)
  read.mockResolvedValueOnce('read')
  await wait(10_000)
  expect(read).toHaveBeenCalledTimes(3)
  await wait(120_000)
  expect(read).toHaveBeenCalledTimes(3)

  await act(() => cache.refetchQueries({ queryKey }))
  expect(read).toHaveBeenCalledTimes(4)
  await wait(5_000)
  expect(read).toHaveBeenCalledTimes(5)
})

test.each([
  ['refused', new IntakeRequestError(404, 'batch_not_found'), 1],
  ['refused for access', new IntakeRequestError(503, 'access_unverified'), 1],
  ['the server is busy', new IntakeRequestError(429, 'rate_limited'), 2],
  ['the server failed', new IntakeRequestError(500, 'internal'), 2],
])('%s: asked again only when the answer could change', async (_name, error, calls) => {
  const read = failing(error)
  await show(read)
  await wait(5_000)
  expect(read).toHaveBeenCalledTimes(calls)
})

test.each(['hidden', 'offline'])('nothing is read while the page is %s', async (state) => {
  const read = failing()
  await show(read)
  await wait(5_000)
  expect(read).toHaveBeenCalledTimes(2)

  const set = (away: boolean) => {
    if (state === 'hidden') {
      hidden = away
      document.dispatchEvent(new Event('visibilitychange'))
    } else {
      online = !away
      window.dispatchEvent(new Event(away ? 'offline' : 'online'))
    }
  }

  act(() => set(true))
  await wait(300_000)
  expect(read).toHaveBeenCalledTimes(2)
  act(() => set(false))
  await wait(5_000)
  expect(read).toHaveBeenCalledTimes(3)
})

test('a polled read, one its owner refreshes and another batch’s are left alone', async () => {
  const polled = failing()
  await show(polled, { refetchInterval: 60_000 })
  const owned = failing()
  await show(owned, { meta: { liveReconcile: false } })
  const other = failing()
  await show(other, { batchId: OTHER })
  await wait(30_000)
  expect(polled).toHaveBeenCalledTimes(1)
  expect(owned).toHaveBeenCalledTimes(1)
  expect(other).toHaveBeenCalledTimes(1)
})

test('the caller’s own read stands in for its key', async () => {
  const own = vi.fn(async () => undefined)
  const read = failing()

  function Capture() {
    useFailedReadRetry(BATCH, { queryKey: OWN, read: own })
    useQuery({ queryKey: OWN, queryFn: read })
    return null
  }

  render(
    <ServerStateProvider scope={fixtureScope} client={createServerQueryClient()}>
      <Capture />
    </ServerStateProvider>,
  )
  await wait(5_000)
  expect(own).toHaveBeenCalledTimes(1)
  expect(read).toHaveBeenCalledTimes(1)
  await wait(10_000)
  expect(own).toHaveBeenCalledTimes(2)
})

test('nothing is read once the page is gone', async () => {
  const read = failing()
  const { unmount } = await show(read)
  unmount()
  await wait(60_000)
  expect(read).toHaveBeenCalledTimes(1)
})
