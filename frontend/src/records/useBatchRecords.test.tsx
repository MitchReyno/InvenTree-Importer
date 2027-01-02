import { CATALOGUE_CHECK_MS } from '#/catalogue/check'
import { freshReads } from '#/queries/fresh-reads'
import { FAILED_READ_RECOVERY_MS } from '#/queries/useFreshRead'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, expect, test, vi, onTestFinished } from 'vitest'
import {
  MAX_EXISTING_RECORDS,
  type BatchRecordDto,
  type BatchRecordsDto,
  type CaptureSnapshotDto,
  type RecordExistingValuesDto,
} from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import {
  batchRecords,
  captureLot,
  captureNote,
  captureSnapshot,
  nextCapture,
  testId,
  EMPTY_CAPTURE,
} from '@invimport/contracts/testing'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import { createServerQueryClient } from '#/queries/client'
import { deferred } from '#/test/deferred'
import { fixtureScope } from '#/test/render'
import {
  deriveExistingKeys,
  useBatchRecords,
  useExistingValues,
  type RecordsClient,
} from './useBatchRecords'
import { RetainedPollIntervalContext, WriteGateContext } from '#/context'
import { createWriteGate, type WriteGate } from '#/lifecycle/write-gate'

afterEach(() => {
  vi.useRealTimers()
})

const batchBase: CaptureSnapshotDto = {
  ...EMPTY_CAPTURE,
  id: '10000000-0000-4000-8000-000000000001',
  source_id: '20000000-0000-4000-8000-000000000002',
  actor_id: '30000000-0000-4000-8000-000000000003',
  target_context_id: fixtureScope.targetContextId,
  title: 'Test batch',
  revision: '7',
  updated_at: '2026-11-03T00:00:00Z',
  archived: false,
  defaults: { location: { mode: 'unset' } },
  lots: [],
  parts: [],
  notes: [],
  observations: [],
  cursor: { stream_id: '50000000-0000-4000-8000-000000000005', sequence: '0' },
}

const mappedRecord = (key: string, type: BatchRecordDto['type'], pk: string): BatchRecordDto =>
  ({
    key,
    type,
    label: key,
    state: 'exists',
    target: null,
    fields: [],
    part_ids: [],
    lot_ids: [],
    decision: null,
    mapped: { model: type === 'location' ? 'location' : 'company', pk },
  }) as unknown as BatchRecordDto

function makeWrapper(client = createServerQueryClient(), gate?: WriteGate) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <WriteGateContext.Provider value={gate}>
        <ServerStateProvider scope={fixtureScope} client={client}>
          {children}
        </ServerStateProvider>
      </WriteGateContext.Provider>
    )
  }
}

test('once the page needs an update, no lookup is sent and the values read stay, marked last checked', async () => {
  const existingLookup = vi.fn<NonNullable<RecordsClient['existingLookup']>>(async (_id, body) => ({
    target_context_id: fixtureScope.targetContextId,
    truncated: false,
    records: body.keys.map((key) => ({
      key,
      status: 'found' as const,
      fields: [{ name: 'name', value: key }],
    })),
  }))
  const client: RecordsClient = { read: vi.fn(), existingLookup }
  const gate = createWriteGate()
  const { result, rerender } = renderHook(
    ({ keys, revision }: { keys: string[]; revision: string }) =>
      useExistingValues(client, batchBase.id, revision, keys),
    {
      initialProps: { keys: ['location:1'], revision: '7' },
      wrapper: makeWrapper(createServerQueryClient(), gate),
    },
  )
  await waitFor(() => expect(result.current.data?.records).toHaveLength(1))
  expect(result.current.closed).toBeUndefined()

  act(() => gate.latch('update_required'))
  expect(result.current.closed?.checkedAt.get('location:1')).toEqual(expect.any(Number))
  expect(result.current.data?.records.map((item) => item.key)).toEqual(['location:1'])
  // A new key or revision would read again; neither does now.
  rerender({ keys: ['location:1', 'location:2'], revision: '8' })
  rerender({ keys: ['location:1'], revision: '7' })
  expect(existingLookup).toHaveBeenCalledOnce()
  expect(result.current.failedKeys.size).toBe(0)
  expect(result.current.data?.records.map((item) => item.key)).toEqual(['location:1'])
})

test('deriveExistingKeys puts selected detail first, includes draft parents, and deduplicates overlapping keys', () => {
  const batchWithDraftParent: CaptureSnapshotDto = {
    ...batchBase,
    settings_intent: {
      version: '1',
      actor_id: batchBase.actor_id,
      created_at: '2026-11-03T00:00:00Z',
      default_location_draft: 'draft-1',
      value: {
        supplier: { absent: true, selection: { mode: 'unset' } },
        order: {
          reference: { mode: 'none' },
          purchase_date: { mode: 'none' },
        },
        shared_tags: { manual: [], auto: false },
      },
    },
    reference_drafts: [
      {
        draft_id: 'draft-1',
        kind: 'location',
        version: '1',
        actor_id: batchBase.actor_id,
        created_at: '2026-11-03T00:00:00Z',
        value: {
          name: 'Sub-drawer',
          description: '',
          parent: {
            observation_id: 'obs-10',
            target_context_id: fixtureScope.targetContextId,
            model: 'location',
            pk: '10',
          },
        },
      },
    ],
    observations: [
      {
        id: 'obs-10',
        target_context_id: fixtureScope.targetContextId,
        model: 'location',
        pk: '10',
        label: 'Bench',
        observed_at: '2026-11-03T00:00:00Z',
      },
    ],
  }
  const draftRecord = {
    key: 'location:draft:draft-1',
    type: 'location',
    label: 'Sub-drawer',
    state: 'new',
    target: null,
    fields: [],
    part_ids: [],
    lot_ids: [],
    decision: null,
  } as unknown as BatchRecordDto
  const parentRecord = mappedRecord('location:10', 'location', '10')
  const selectedOutsideFilter = mappedRecord('location:60', 'location', '60')

  const keys = deriveExistingKeys(
    batchWithDraftParent,
    'location',
    [draftRecord, parentRecord],
    selectedOutsideFilter,
  )
  expect(keys).toEqual(['location:60', 'location:10'])

  const companyEmpty = deriveExistingKeys(
    batchBase,
    'company',
    [mappedRecord('company:supplier:1', 'company', '1')],
    null,
  )
  expect(companyEmpty).toEqual([])
})

test('more than 50 keys run sequentially with max concurrency 1, isolate partial failure, and reuse fresh cache', async () => {
  const keys = Array.from({ length: 62 }, (_, index) => `location:${index + 1}`)
  const chunk1 = deferred<RecordExistingValuesDto>()
  const chunk2 = deferred<RecordExistingValuesDto>()
  let inFlight = 0
  let maxConcurrency = 0
  const calls: { revision: string; keys: string[] }[] = []

  const existingLookup = vi.fn<NonNullable<RecordsClient['existingLookup']>>(async (_id, body) => {
    calls.push(body)
    inFlight += 1
    maxConcurrency = Math.max(maxConcurrency, inFlight)
    try {
      const target = calls.length === 1 ? chunk1.promise : chunk2.promise
      return await target
    } finally {
      inFlight -= 1
    }
  })

  const client: RecordsClient = {
    read: vi.fn(),
    existingLookup,
  }
  const queryClient = createServerQueryClient()
  const { result, rerender } = renderHook(
    ({ activeKeys }: { activeKeys: string[] }) =>
      useExistingValues(client, batchBase.id, '7', activeKeys),
    {
      initialProps: { activeKeys: keys },
      wrapper: makeWrapper(queryClient),
    },
  )

  expect(calls).toHaveLength(1)
  expect(calls[0].keys).toHaveLength(MAX_EXISTING_RECORDS)
  expect(result.current.pendingKeys.has('location:1')).toBe(true)
  expect(result.current.pendingKeys.has('location:62')).toBe(true)

  await act(async () => {
    chunk1.resolve({
      target_context_id: fixtureScope.targetContextId,
      truncated: false,
      records: [
        {
          key: 'location:1',
          status: 'found',
          fields: [
            { name: 'name', value: 'Bin 1' },
            { name: 'description', value: null },
            { name: 'path', value: 'Bench/Bin 1' },
          ],
        },
      ],
    })
    await chunk1.promise
  })

  await waitFor(() => expect(calls).toHaveLength(2))
  expect(calls[1].keys).toHaveLength(12)
  expect(maxConcurrency).toBe(1)
  // Chunk 1 data is already available while chunk 2 is pending.
  expect(result.current.data?.records.map((item) => item.key)).toEqual(['location:1'])

  await act(async () => {
    chunk2.reject(new Error('upstream_timeout'))
    await chunk2.promise.catch(() => undefined)
  })

  await waitFor(() => expect(result.current.failedKeys.has('location:62')).toBe(true))
  expect(result.current.failedKeys.has('location:1')).toBe(false)
  expect(result.current.data?.records.map((item) => item.key)).toEqual(['location:1'])

  // Fresh cache for chunk 1 is reused without re-fetching when selecting only chunk 1 keys.
  rerender({ activeKeys: keys.slice(0, MAX_EXISTING_RECORDS) })
  expect(calls).toHaveLength(2)
})

test('a shown record is looked up again each minute, and after a failure, and says how that stands', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  onTestFinished(() => void vi.useRealTimers())
  const existingLookup = vi.fn<NonNullable<RecordsClient['existingLookup']>>(async (_id, body) => ({
    target_context_id: fixtureScope.targetContextId,
    truncated: false,
    records: body.keys.map((key) => ({ key, status: 'found' as const, fields: [] })),
  }))
  const cache = createServerQueryClient()
  const { result } = renderHook(
    () => useExistingValues({ read: vi.fn(), existingLookup }, batchBase.id, '7', ['location:1']),
    { wrapper: makeWrapper(cache) },
  )

  const check = () => result.current.checks?.get('location:1')

  await waitFor(() => expect(check()?.standing).toBe('current'))
  const first = check()!.at

  await act(() => vi.advanceTimersByTimeAsync(CATALOGUE_CHECK_MS))
  await waitFor(() => expect(check()!.at).toBeGreaterThan(first))
  act(() => freshReads(cache).noteHint())
  expect(check()?.standing).toBe('updating')

  existingLookup.mockRejectedValueOnce(new Error('offline'))
  await act(() => cache.invalidateQueries())
  await waitFor(() => expect(result.current.failedKeys.has('location:1')).toBe(true))
  await act(() => vi.advanceTimersByTimeAsync(FAILED_READ_RECOVERY_MS))
  await waitFor(() => expect(check()?.standing).toBe('current'))
})

test('a record InvenTree couldn’t be read for is looked up again as soon as a failure is', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  onTestFinished(() => void vi.useRealTimers())

  const answer = (status: 'found' | 'unavailable'): RecordExistingValuesDto => ({
    target_context_id: fixtureScope.targetContextId,
    truncated: false,
    records: [
      { key: 'location:1', status: 'found', fields: [] },
      status === 'found'
        ? { key: 'location:2', status, fields: [] }
        : { key: 'location:2', status },
    ],
  })

  const existingLookup = vi
    .fn<NonNullable<RecordsClient['existingLookup']>>(async () => answer('found'))
    .mockResolvedValueOnce(answer('unavailable'))
  const keys = ['location:1', 'location:2']
  const { result } = renderHook(
    () => useExistingValues({ read: vi.fn(), existingLookup }, batchBase.id, '7', keys),
    { wrapper: makeWrapper() },
  )

  const standings = () => keys.map((key) => result.current.checks?.get(key)?.standing)

  await waitFor(() => expect(standings()).toEqual(['current', 'unavailable']))
  await act(() => vi.advanceTimersByTimeAsync(FAILED_READ_RECOVERY_MS))
  await waitFor(() => expect(standings()).toEqual(['current', 'current']))
  expect(existingLookup).toHaveBeenCalledTimes(2)
})

test.each(['unreadable', 'failing'])(
  'a chunk %s over and over doesn’t hold up the retries of the next',
  async (how) => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    onTestFinished(() => void vi.useRealTimers())
    const keys = Array.from({ length: 62 }, (_, index) => `location:${index + 1}`)
    const asked: string[] = []
    const existingLookup = vi.fn<NonNullable<RecordsClient['existingLookup']>>(
      async (_id, body) => {
        asked.push(body.keys[0])
        // Slow enough for each retry of the first chunk to be under way when the next one's is due.
        await new Promise((resolve) => setTimeout(resolve, 2_000))
        if (how === 'failing' && body.keys[0] === 'location:1') {
          throw new Error('offline')
        }
        return {
          target_context_id: fixtureScope.targetContextId,
          truncated: false,
          records: [{ key: body.keys[0], status: 'unavailable' }],
        }
      },
    )
    renderHook(
      () => useExistingValues({ read: vi.fn(), existingLookup }, batchBase.id, '7', keys),
      {
        wrapper: makeWrapper(),
      },
    )
    await act(() => vi.advanceTimersByTimeAsync(4_500))
    expect(asked).toEqual(['location:1', 'location:51'])

    await act(() => vi.advanceTimersByTimeAsync(3 * FAILED_READ_RECOVERY_MS + 8_000))
    // Its first read and, at 15 s from the end of each, three more.
    expect(asked.filter((key) => key === 'location:51')).toHaveLength(4)
  },
)

test('choosing another record doesn’t put off the next check of the chunks it leaves alone', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  onTestFinished(() => void vi.useRealTimers())
  const all = Array.from({ length: 62 }, (_, index) => `location:${index + 1}`)
  const asked: string[] = []
  const existingLookup = vi.fn<NonNullable<RecordsClient['existingLookup']>>(async (_id, body) => {
    asked.push(body.keys.at(-1)!)
    return {
      target_context_id: fixtureScope.targetContextId,
      truncated: false,
      records: body.keys.map((key) => ({ key, status: 'found' as const, fields: [] })),
    }
  })
  const { rerender } = renderHook(
    ({ keys }) => useExistingValues({ read: vi.fn(), existingLookup }, batchBase.id, '7', keys),
    { initialProps: { keys: all }, wrapper: makeWrapper() },
  )

  const secondChunk = () => asked.filter((key) => key === 'location:62').length

  await waitFor(() => expect(secondChunk()).toBe(1))

  await act(() => vi.advanceTimersByTimeAsync(CATALOGUE_CHECK_MS - 5_000))
  // The chosen record comes first, which changes the first chunk and not the second.
  rerender({ keys: [all[1], all[0], ...all.slice(2)] })
  await act(() => vi.advanceTimersByTimeAsync(6_000))
  expect(secondChunk()).toBe(2)
})

test('a 409 revision_conflict stops later chunks, discards partial details, and refreshes projection', async () => {
  const keys = Array.from({ length: 60 }, (_, index) => `location:${index + 1}`)
  const onConflict = vi.fn()
  const existingLookup = vi
    .fn<NonNullable<RecordsClient['existingLookup']>>()
    .mockResolvedValueOnce({
      target_context_id: fixtureScope.targetContextId,
      truncated: false,
      records: [
        {
          key: 'location:1',
          status: 'found',
          fields: [{ name: 'name', value: 'Bin 1' }],
        },
      ],
    })
    .mockRejectedValueOnce(new IntakeRequestError(409, 'revision_conflict'))

  const client: RecordsClient = { read: vi.fn(), existingLookup }
  const queryClient = createServerQueryClient()
  const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries')

  const { result } = renderHook(
    () => useExistingValues(client, batchBase.id, '7', keys, onConflict),
    {
      wrapper: makeWrapper(queryClient),
    },
  )

  await waitFor(() => expect(onConflict).toHaveBeenCalledTimes(1))
  expect(existingLookup).toHaveBeenCalledTimes(2)
  expect(result.current.data).toBeUndefined()
  expect(invalidateSpy).toHaveBeenCalled()
})

test('changing revision mid-read prevents late responses from applying to the new view', async () => {
  const rev7Response = deferred<RecordExistingValuesDto>()
  const rev8Response = deferred<RecordExistingValuesDto>()
  const existingLookup = vi
    .fn<NonNullable<RecordsClient['existingLookup']>>()
    .mockReturnValueOnce(rev7Response.promise)
    .mockReturnValueOnce(rev8Response.promise)
  const client: RecordsClient = { read: vi.fn(), existingLookup }
  const queryClient = createServerQueryClient()

  const { result, rerender } = renderHook(
    ({ revision }: { revision: string }) =>
      useExistingValues(client, batchBase.id, revision, ['company:supplier:60']),
    {
      initialProps: { revision: '7' },
      wrapper: makeWrapper(queryClient),
    },
  )

  expect(existingLookup).toHaveBeenCalledTimes(1)
  rerender({ revision: '8' })
  await waitFor(() => expect(existingLookup).toHaveBeenCalledTimes(2))

  await act(async () => {
    rev7Response.resolve({
      target_context_id: fixtureScope.targetContextId,
      truncated: false,
      records: [
        {
          key: 'company:supplier:60',
          status: 'found',
          fields: [{ name: 'name', value: 'Old Revision Co' }],
        },
      ],
    })
    await rev7Response.promise
  })
  expect(result.current.data).toBeUndefined()

  await act(async () => {
    rev8Response.resolve({
      target_context_id: fixtureScope.targetContextId,
      truncated: false,
      records: [
        {
          key: 'company:supplier:60',
          status: 'found',
          fields: [{ name: 'name', value: 'New Revision Co' }],
        },
      ],
    })
    await rev8Response.promise
  })
  await waitFor(() =>
    expect(
      result.current.data?.records[0]?.status === 'found' &&
        result.current.data.records[0].fields[0].value,
    ).toBe('New Revision Co'),
  )
})

test('once closed, a chunk’s values stand when a refresh held across the latch then fails', async () => {
  const refresh = deferred<RecordExistingValuesDto>()
  let calls = 0
  const existingLookup = vi.fn<NonNullable<RecordsClient['existingLookup']>>(async (_id, body) => {
    calls += 1
    if (calls > 1) {
      return refresh.promise
    }
    return {
      target_context_id: fixtureScope.targetContextId,
      truncated: false,
      records: body.keys.map((key) => ({
        key,
        status: 'found' as const,
        fields: [{ name: 'name', value: key }],
      })),
    }
  })
  const gate = createWriteGate()
  const { result } = renderHook(
    () => useExistingValues({ read: vi.fn(), existingLookup }, batchBase.id, '7', ['location:1']),
    { wrapper: makeWrapper(createServerQueryClient(), gate) },
  )
  await waitFor(() => expect(result.current.data?.records).toHaveLength(1))
  const first = result.current
  act(() => void first.refetch())
  await waitFor(() => expect(existingLookup).toHaveBeenCalledTimes(2))
  act(() => gate.latch('update_required'))
  await act(async () => {
    refresh.reject(new Error('upstream_timeout'))
    await refresh.promise.catch(() => undefined)
  })

  await waitFor(() => expect(result.current.isFetching).toBe(false))
  expect(result.current.failedKeys.size).toBe(0)
  expect(result.current.data?.records.map((item) => item.key)).toEqual(['location:1'])
  expect(result.current.closed?.checkedAt.get('location:1')).toEqual(expect.any(Number))
})

test('once closed, each record is labelled with its own chunk’s read time', async () => {
  const keys = Array.from(
    { length: MAX_EXISTING_RECORDS + 1 },
    (_, index) => `location:${index + 1}`,
  )
  const second = deferred<RecordExistingValuesDto>()

  const found = (chunk: string[]): RecordExistingValuesDto => ({
    target_context_id: fixtureScope.targetContextId,
    truncated: false,
    records: chunk.map((key) => ({ key, status: 'found' as const, fields: [] })),
  })

  const now = vi.spyOn(Date, 'now').mockReturnValue(1_000)
  try {
    const existingLookup = vi.fn<NonNullable<RecordsClient['existingLookup']>>(async (_id, body) =>
      body.keys.includes('location:1') ? found(body.keys) : second.promise,
    )
    const gate = createWriteGate()
    const { result } = renderHook(
      () => useExistingValues({ read: vi.fn(), existingLookup }, batchBase.id, '7', keys),
      { wrapper: makeWrapper(createServerQueryClient(), gate) },
    )
    await waitFor(() => expect(existingLookup).toHaveBeenCalledTimes(2))
    now.mockReturnValue(301_000)
    await act(async () => {
      second.resolve(found([`location:${MAX_EXISTING_RECORDS + 1}`]))
      await second.promise
    })
    await waitFor(() => expect(result.current.data?.records).toHaveLength(keys.length))
    act(() => gate.latch('update_required'))
    expect(result.current.closed?.checkedAt.get('location:1')).toBe(1_000)
    expect(result.current.closed?.checkedAt.get(`location:${MAX_EXISTING_RECORDS + 1}`)).toBe(
      301_000,
    )
  } finally {
    now.mockRestore()
  }
})

test.each([
  ['a revision conflict', () => Promise.reject(new IntakeRequestError(409, 'revision_conflict'))],
  [
    'an unavailable answer',
    () =>
      Promise.resolve<RecordExistingValuesDto>({
        target_context_id: fixtureScope.targetContextId,
        truncated: false,
        records: [{ key: 'location:1', status: 'unavailable' }],
      }),
  ],
])('once closed, %s answering a held refresh replaces nothing', async (_name, answer) => {
  const refresh = deferred<void>()
  let calls = 0
  const existingLookup = vi.fn<NonNullable<RecordsClient['existingLookup']>>(async (_id, body) => {
    calls += 1
    if (calls > 1) {
      await refresh.promise
      return answer()
    }
    return {
      target_context_id: fixtureScope.targetContextId,
      truncated: false,
      records: body.keys.map((key) => ({
        key,
        status: 'found' as const,
        fields: [{ name: 'name', value: key }],
      })),
    }
  })
  const gate = createWriteGate()
  const queryClient = createServerQueryClient()
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
  const onConflict = vi.fn()

  const { result, rerender } = renderHook(
    ({ shown }: { shown: boolean }) =>
      useExistingValues(
        { read: vi.fn(), existingLookup },
        batchBase.id,
        '7',
        shown ? ['location:1'] : [],
        onConflict,
      ),
    { initialProps: { shown: true }, wrapper: makeWrapper(queryClient, gate) },
  )
  await waitFor(() => expect(result.current.data?.records).toHaveLength(1))
  const first = result.current
  act(() => void first.refetch())
  await waitFor(() => expect(existingLookup).toHaveBeenCalledTimes(2))
  act(() => gate.latch('update_required'))
  const checked = result.current.closed?.checkedAt.get('location:1')
  expect(checked).toEqual(expect.any(Number))
  await act(async () => {
    refresh.resolve()
    await new Promise((resolve) => setTimeout(resolve, 20))
  })

  expect(result.current.isPending).toBe(false)
  expect(result.current.failedKeys.size).toBe(0)
  expect(result.current.data?.records).toEqual([
    { key: 'location:1', status: 'found', fields: [{ name: 'name', value: 'location:1' }] },
  ])
  expect(result.current.closed?.checkedAt.get('location:1')).toBe(checked)
  // No conflict recovery reloads Records under unsaved work.
  expect(onConflict).not.toHaveBeenCalled()
  expect(invalidate).not.toHaveBeenCalled()

  // Leaving the record and coming back keeps the value read before the latch.
  rerender({ shown: false })
  expect(result.current.data).toBeUndefined()
  rerender({ shown: true })
  expect(result.current.data?.records.map((record) => record.status)).toEqual(['found'])
  expect(result.current.closed?.checkedAt.get('location:1')).toBe(checked)
  expect(existingLookup).toHaveBeenCalledTimes(2)
})

test('once closed, a reordered view finds values read in another chunk, after the cache lets them go', async () => {
  const existingLookup = vi.fn<NonNullable<RecordsClient['existingLookup']>>(async (_id, body) => ({
    target_context_id: fixtureScope.targetContextId,
    truncated: false,
    records: body.keys.map((key) => ({
      key,
      status: 'found' as const,
      fields: [{ name: 'name', value: key }],
    })),
  }))
  const gate = createWriteGate()
  const queryClient = createServerQueryClient()
  const { result, rerender } = renderHook(
    ({ keys }: { keys: string[] }) =>
      useExistingValues({ read: vi.fn(), existingLookup }, batchBase.id, '7', keys),
    {
      initialProps: { keys: ['location:a', 'location:b'] },
      wrapper: makeWrapper(queryClient, gate),
    },
  )
  await waitFor(() => expect(result.current.data?.records).toHaveLength(2))
  const checked = queryClient
    .getQueryCache()
    .getAll()
    .find((query) => query.queryKey.includes('records-existing-lookup'))?.state.dataUpdatedAt

  act(() => gate.latch('update_required'))
  // Selecting B puts it first; its chunk key changes, and unused reads leave the cache in time.
  queryClient.removeQueries()
  rerender({ keys: ['location:b', 'location:a'] })
  expect(result.current.data?.records.map((record) => record.key)).toEqual([
    'location:b',
    'location:a',
  ])
  expect(result.current.closed?.checkedAt.get('location:b')).toBe(checked)
  rerender({ keys: ['location:b'] })
  expect(result.current.data?.records.map((record) => record.key)).toEqual(['location:b'])
  expect(existingLookup).toHaveBeenCalledOnce()
})

test('values read before a latch that fires while Records is closed are there when it reopens', async () => {
  const existingLookup = vi.fn<NonNullable<RecordsClient['existingLookup']>>(async (_id, body) => ({
    target_context_id: fixtureScope.targetContextId,
    truncated: false,
    records: body.keys.map((key) => ({
      key,
      status: 'found' as const,
      fields: [{ name: 'name', value: key }],
    })),
  }))
  const gate = createWriteGate()
  const queryClient = createServerQueryClient()
  const { result, rerender } = renderHook(
    ({ keys }: { keys: string[] }) =>
      useExistingValues({ read: vi.fn(), existingLookup }, batchBase.id, '7', keys),
    { initialProps: { keys: ['location:a'] }, wrapper: makeWrapper(queryClient, gate) },
  )
  await waitFor(() => expect(result.current.data?.records).toHaveLength(1))

  // Records shows nothing at the latch, and its unused read leaves the cache before it reopens.
  rerender({ keys: [] })
  act(() => gate.latch('update_required'))
  queryClient.removeQueries()
  rerender({ keys: ['location:a'] })
  expect(result.current.data?.records.map((record) => record.key)).toEqual(['location:a'])
  expect(result.current.closed?.checkedAt.get('location:a')).toEqual(expect.any(Number))
  expect(existingLookup).toHaveBeenCalledOnce()
})

test('useBatchRecords polls at the retained interval when a truncated live channel skips an older batch', async () => {
  vi.useFakeTimers()
  // This page's own batch, renamed six times since creation: one event and revision per edit.
  const polled = nextCapture(
    captureSnapshot({
      id: batchBase.id,
      actor_id: fixtureScope.actorId,
      target_context_id: fixtureScope.targetContextId,
    }),
    { events: 6, batch: 6 },
    (read) => ({ ...read, title: 'Test batch', updated_at: '2026-11-03T00:00:00.000Z' }),
  )
  const payload = batchRecords(polled)
  // Another tab adds a lot, which writes its note too (`add_lot`); the truncated channel never
  // tells this page, which still holds revision 7.
  const lot = captureLot()
  const later = batchRecords(
    nextCapture(polled, { events: 1, batch: 1 }, (read) => ({
      ...read,
      updated_at: '2026-11-03T00:05:00.000Z',
      lots: [lot],
      notes: [
        ...read.notes,
        captureNote({
          id: testId('e', 1),
          subject_id: lot.id,
          actor_id: read.actor_id,
          created_at: '2026-11-03T00:05:00.000Z',
        }),
      ],
    })),
  )
  const lotKey = `stock_item:${lot.id}`
  const read = vi
    .fn<() => Promise<BatchRecordsDto>>()
    .mockResolvedValueOnce(payload)
    .mockResolvedValue(later)
  const client = createServerQueryClient()
  const { result } = renderHook(() => useBatchRecords({ read }, batchBase.id, '7'), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <RetainedPollIntervalContext.Provider value={15_000}>
        <ServerStateProvider scope={fixtureScope} client={client}>
          {children}
        </ServerStateProvider>
      </RetainedPollIntervalContext.Provider>
    ),
  })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1)
  })
  expect(read).toHaveBeenCalledTimes(1)
  expect(result.current.data?.revision).toBe('7')
  expect(result.current.data?.records.map((record) => record.key)).not.toContain(lotKey)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000)
  })
  expect(read).toHaveBeenCalledTimes(2)
  // The poll shows what changed since the first read, not just that the timer fired.
  expect(result.current.data).toEqual(later)
  expect(result.current.data?.revision).toBe('8')
  expect(result.current.data?.records.map((record) => record.key)).toContain(lotKey)
})
