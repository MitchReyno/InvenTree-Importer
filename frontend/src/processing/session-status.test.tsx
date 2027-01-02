import { act, renderHook, waitFor } from '@testing-library/react'
import type { QueryClient } from '@tanstack/react-query'
import { expect, it, onTestFinished, vi } from 'vitest'
import { useSessionStatuses } from './session-status'
import type { ProcessingClient } from './types'
import type { ReactNode } from 'react'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import { RetainedPollIntervalContext } from '#/context'
import { createServerQueryClient, RETAINED_POLL_INTERVAL_MS } from '#/queries/client'
import { freshReads } from '#/queries/fresh-reads'
import { serverQueryKey } from '#/queries/scope'
import { deferred } from '#/test/deferred'
import { pushLine } from '#/test/pushed-line'
import { fixtureScope } from '#/test/render'

function wrapper({ children }: { children: ReactNode }) {
  return <ServerStateProvider scope={fixtureScope}>{children}</ServerStateProvider>
}

/** Live updates connected: no retained poll, so only hints and recovery re-read. */
function liveWrapper(client: QueryClient) {
  return function Live({ children }: { children: ReactNode }) {
    return (
      <ServerStateProvider scope={fixtureScope} client={client}>
        <RetainedPollIntervalContext.Provider value={false}>
          {children}
        </RetainedPollIntervalContext.Provider>
      </ServerStateProvider>
    )
  }
}

const statusKey = (revision: string) =>
  serverQueryKey(fixtureScope, 'processing', 'b', 'status', revision)

const job = (id: string, stage: string, subject: string | null, text: string | null, at = '') => ({
  id,
  stage,
  subject_id: subject,
  session_state: 'running',
  ...(text ? { latest_status: { text, at } } : {}),
})

it('reads the lead session’s line and each lot’s newest line, re-reading when the revision moves', async () => {
  const read = vi
    .fn()
    .mockResolvedValueOnce({ jobs: [job('lead', 'examine', null, 'Finding items')] })
    .mockResolvedValueOnce({
      jobs: [
        job('lead', 'examine', null, 'Grouping the reel photos'),
        job('r1', 'research', 'l1', 'Checking the datasheet', '2026-11-06T10:02:00.000Z'),
        job('i1', 'images', 'l1', 'Choosing a photo', '2026-11-06T10:01:00.000Z'),
      ],
    })
  const client = { read, history: vi.fn() } as unknown as ProcessingClient
  const { result, rerender } = renderHook(
    ({ revision }) => useSessionStatuses(client, 'b', revision),
    { initialProps: { revision: '4' }, wrapper },
  )
  await waitFor(() => expect(result.current.lead).toBe('Finding items'))
  expect(result.current.leadRunning).toBe(true)
  expect(result.current.lots.size).toBe(0)
  rerender({ revision: '5' })
  await waitFor(() => expect(result.current.lead).toBe('Grouping the reel photos'))
  expect(result.current.lots.get('l1')).toBe('Research · Checking the datasheet')
  expect(client.history).not.toHaveBeenCalled()
})

it('reads nothing where sessions are not supported', () => {
  const read = vi.fn()
  const { result } = renderHook(
    () => useSessionStatuses({ read } as unknown as ProcessingClient, 'b', '1'),
    { wrapper },
  )
  expect(result.current).toEqual({
    lead: undefined,
    leadRunning: false,
    leadState: 'current',
    statusCurrent: true,
    lots: new Map(),
  })
  expect(read).not.toHaveBeenCalled()
})

it('leaves out the last line of a session that has finished or ended', async () => {
  const ended = (id: string, state: string) => ({
    ...job(id, 'research', id, 'Old line', '2026-11-06T10:00:00.000Z'),
    session_state: state,
  })

  const read = vi.fn().mockResolvedValue({
    jobs: [
      ended('l1', 'finished'),
      ended('l2', 'cancelled'),
      job('l3', 'images', 'l3', 'Now', 'x'),
    ],
  })
  const client = { read, history: vi.fn() } as unknown as ProcessingClient
  const { result } = renderHook(() => useSessionStatuses(client, 'b', '1'), { wrapper })
  await waitFor(() => expect(result.current.lots.size).toBe(1))
  expect(result.current.lots.get('l3')).toBe('Images · Now')
})

it('drops its statuses when a later read fails, so Capture stops claiming sorting', async () => {
  const read = vi
    .fn()
    .mockResolvedValueOnce({ jobs: [job('lead', 'examine', null, 'Sorting reels')] })
    .mockRejectedValueOnce(new Error('offline'))
  const client = { read, history: vi.fn() } as unknown as ProcessingClient
  const { result, rerender } = renderHook(
    ({ revision }) => useSessionStatuses(client, 'b', revision),
    { initialProps: { revision: '1' }, wrapper },
  )
  await waitFor(() => expect(result.current.leadRunning).toBe(true))
  rerender({ revision: '2' })
  await waitFor(() => expect(result.current.leadState).toBe('unavailable'))
  expect(result.current.leadRunning).toBe(false)
  expect(result.current.lead).toBeUndefined()
})

it('polls only while live updates are unavailable', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const read = vi
      .fn()
      .mockResolvedValueOnce({ jobs: [job('lead', 'examine', null, 'Finding items')] })
      .mockResolvedValue({ jobs: [job('lead', 'examine', null, 'Grouping reels')] })
    const client = { read, history: vi.fn() } as unknown as ProcessingClient
    const live = renderHook(() => useSessionStatuses(client, 'b', '1'), {
      wrapper: liveWrapper(createServerQueryClient()),
    })
    await waitFor(() => expect(live.result.current.lead).toBe('Finding items'))
    await vi.advanceTimersByTimeAsync(RETAINED_POLL_INTERVAL_MS * 3)
    expect(read).toHaveBeenCalledTimes(1)
    live.unmount()

    const polling = renderHook(() => useSessionStatuses(client, 'b', '1'), { wrapper })
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2))
    await vi.advanceTimersByTimeAsync(RETAINED_POLL_INTERVAL_MS + 100)
    await waitFor(() => expect(read).toHaveBeenCalledTimes(3))
    polling.unmount()
  } finally {
    vi.useRealTimers()
  }
})

it('a status-only hint shows the lines updating but keeps Sorting; a session hint holds Sorting until a new read', async () => {
  const cache = createServerQueryClient()
  const first = deferred<unknown>()
  const second = deferred<unknown>()
  const read = vi
    .fn()
    .mockResolvedValueOnce({ jobs: [job('lead', 'examine', null, 'Sorting reels')] })
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise)
  const client = { read, history: vi.fn() } as unknown as ProcessingClient
  const { result } = renderHook(() => useSessionStatuses(client, 'b', '1'), {
    wrapper: liveWrapper(cache),
  })
  await waitFor(() => expect(result.current.leadRunning).toBe(true))
  expect(result.current).toMatchObject({ leadState: 'current', statusCurrent: true })

  // Status traffic: the line is stale, the running claim isn't.
  act(() => freshReads(cache).noteHint(() => ({ command: false, display: true })))
  expect(result.current).toMatchObject({
    leadRunning: true,
    leadState: 'current',
    statusCurrent: false,
  })
  act(() => {
    void cache.invalidateQueries({ queryKey: statusKey('1') })
  })
  await act(async () => first.resolve({ jobs: [job('lead', 'examine', null, 'Still sorting')] }))
  await waitFor(() => expect(result.current.statusCurrent).toBe(true))
  expect(result.current.lead).toBe('Still sorting')

  // A session change: Sorting and Finding… wait for a read after it.
  act(() => freshReads(cache).noteHint())
  expect(result.current).toMatchObject({ leadRunning: false, leadState: 'updating' })
  act(() => {
    void cache.invalidateQueries({ queryKey: statusKey('1') })
  })
  await act(async () => second.resolve({ jobs: [job('lead', 'examine', null, 'Sorted')] }))
  await waitFor(() => expect(result.current.leadState).toBe('current'))
  expect(result.current.leadRunning).toBe(true)
})

it('a failed read reports the lead unavailable, and a cancelled attempt never shows as sorting', async () => {
  const read = vi
    .fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({
      jobs: [{ ...job('lead', 'examine', null, 'Sorting reels'), state: 'cancelled' }],
    })
  const client = { read, history: vi.fn() } as unknown as ProcessingClient
  const { result } = renderHook(() => useSessionStatuses(client, 'b', '1'), {
    wrapper: liveWrapper(createServerQueryClient()),
  })
  await waitFor(() => expect(result.current.leadState).toBe('unavailable'))
  expect(result.current.leadRunning).toBe(false)
})

it('after a failed read, a new revision does not bring back the old lines while it loads', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    let finish: (value: unknown) => void = () => undefined

    const read = vi
      .fn()
      .mockResolvedValueOnce({ jobs: [job('lead', 'examine', null, 'Sorting reels')] })
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
    const client = { read, history: vi.fn() } as unknown as ProcessingClient
    const { result, rerender } = renderHook(
      ({ revision }) => useSessionStatuses(client, 'b', revision),
      { initialProps: { revision: '1' }, wrapper },
    )
    await waitFor(() => expect(result.current.lead).toBe('Sorting reels'))
    await vi.advanceTimersByTimeAsync(RETAINED_POLL_INTERVAL_MS + 100)
    await waitFor(() => expect(result.current.lead).toBeUndefined())
    rerender({ revision: '2' })
    await vi.advanceTimersByTimeAsync(10)
    expect(read).toHaveBeenCalledTimes(3)
    expect(result.current.lead).toBeUndefined()
    finish({ jobs: [job('lead', 'examine', null, 'Done sorting')] })
    await waitFor(() => expect(result.current.lead).toBe('Done sorting'))
  } finally {
    vi.useRealTimers()
  }
})

it('shows a pushed line at once, a lot’s first included, and drops them all when its read fails', async () => {
  const cache = createServerQueryClient()

  const running = (id: string, stage: string, subject: string | null) => ({
    ...job(id, stage, subject, null),
    attempt_id: `attempt-${id}`,
    state: 'running',
  })

  const lead = {
    ...running('lead', 'examine', null),
    latest_status: { text: 'Finding items', at: '2026-11-06T01:00:00.000Z', seq: '9' },
  }
  const read = vi
    .fn()
    .mockResolvedValueOnce({ jobs: [lead, running('r1', 'research', 'l1')] })
    .mockRejectedValueOnce(new Error('offline'))
  const client = { read, history: vi.fn() } as unknown as ProcessingClient
  const { result } = renderHook(() => useSessionStatuses(client, 'b', '4'), {
    wrapper: liveWrapper(cache),
  })
  await waitFor(() => expect(result.current.lead).toBe('Finding items'))

  pushLine(cache, 'attempt-lead', '10', 'Counting the reels')
  pushLine(cache, 'attempt-r1', '1', 'Checking the datasheet')
  expect(result.current.lead).toBe('Counting the reels')
  expect(result.current.lots.get('l1')).toBe('Research · Checking the datasheet')
  expect(result.current.statusCurrent).toBe(true)
  expect(read).toHaveBeenCalledTimes(1)

  await act(async () => {
    await cache.refetchQueries({ queryKey: statusKey('4') })
  })
  await waitFor(() => expect(result.current.leadState).toBe('unavailable'))
  expect(result.current.lead).toBeUndefined()
  expect(result.current.lots.size).toBe(0)
})

it('leaves out lots that left a group whose session goes on, and follows one awaiting a photo', async () => {
  const cache = createServerQueryClient()

  const member = (id: string, state: string, departed: boolean) => ({
    ...job(id, 'research', id, 'Comparing both lots', '2026-11-06T01:00:00.000Z'),
    attempt_id: 'shared',
    state,
    continuation: {
      action: departed ? 'none' : 'running',
      needs: [],
      ...(departed ? { lot: { standing: 'departed', via: null } } : {}),
    },
    latest_status: { text: 'Comparing both lots', at: '2026-11-06T01:00:00.000Z', seq: '4' },
  })

  const read = vi.fn().mockResolvedValue({
    jobs: [
      member('l1', 'cancelled', true),
      // Match skipped its Research: it reads as the lot awaiting a photo does, but for its standing.
      member('l3', 'superseded', true),
      member('l2', 'superseded', false),
    ],
  })
  const client = { read, history: vi.fn() } as unknown as ProcessingClient
  const { result } = renderHook(() => useSessionStatuses(client, 'b', '4'), {
    wrapper: liveWrapper(cache),
  })
  await waitFor(() => expect(result.current.lots.size).toBe(1))

  pushLine(cache, 'shared', '5', 'Checking the pinout')
  expect([...result.current.lots]).toEqual([['l2', 'Research · Checking the pinout']])
})

it('drops its statuses when a refresh outlasts its deadline, though it is still running', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  onTestFinished(() => void vi.useRealTimers())
  const cache = createServerQueryClient()
  const lead = { ...job('lead', 'examine', null, 'Sorting reels'), attempt_id: 'lead' }
  const read = vi.fn().mockResolvedValueOnce({ jobs: [lead] })
  read.mockReturnValue(new Promise(() => {}))
  const client = { read, history: vi.fn() } as unknown as ProcessingClient
  const { result, rerender } = renderHook(
    ({ revision }) => useSessionStatuses(client, 'b', revision),
    { initialProps: { revision: '4' }, wrapper: liveWrapper(cache) },
  )
  await waitFor(() => expect(result.current.lead).toBe('Sorting reels'))
  act(() => {
    freshReads(cache).noteHint()
    void cache.invalidateQueries({ queryKey: statusKey('4') })
  })
  expect(result.current.leadState).toBe('updating')

  await act(() => vi.advanceTimersByTimeAsync(60_000))
  expect(result.current.leadState).toBe('unavailable')
  expect(result.current.lead).toBeUndefined()

  // A new capture revision's read doesn't bring the old line back while it is out.
  rerender({ revision: '5' })
  expect(result.current.lead).toBeUndefined()
})
