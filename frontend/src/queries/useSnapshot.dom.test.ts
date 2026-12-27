import type { QueryClient } from '@tanstack/react-query'
import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BatchRecordsDto } from '@invimport/contracts'
import { TEST_IDS } from '@invimport/contracts/testing'
import { createWriteGate } from '#/lifecycle/write-gate'
import { fixtureScope } from '#/test/render'
import { serverState } from '#/test/server-state'
import { createServerQueryClient } from './client'
import { snapshots } from './snapshots'
import { useRestoredSnapshot, useSnapshotWriter } from './useSnapshot'

const RECORDS: BatchRecordsDto = {
  batch_id: TEST_IDS.batch,
  revision: '1',
  counts: [],
  records: [],
}

describe('a page’s snapshot', () => {
  let cache: QueryClient
  beforeEach(() => {
    cache = createServerQueryClient()
  })
  afterEach(() => {
    cache.clear()
    vi.restoreAllMocks()
  })

  it('is read once, for this scope, and never enters the cache', () => {
    const read = vi.spyOn(snapshots, 'read').mockReturnValue(RECORDS)
    const { rerender, result } = renderHook(() => useRestoredSnapshot('records', TEST_IDS.batch), {
      wrapper: serverState(cache),
    })
    rerender()

    expect(result.current).toBe(RECORDS)
    expect(read.mock.calls).toEqual([['records', fixtureScope, TEST_IDS.batch]])
    expect(cache.getQueryCache().getAll()).toEqual([])
  })

  it('is written for each verified read, even one of equal data', () => {
    const write = vi.spyOn(snapshots, 'write').mockReturnValue(undefined)
    const { rerender } = renderHook(
      ({ id, read }: { read?: BatchRecordsDto; id: number }) =>
        useSnapshotWriter('records', TEST_IDS.batch, read, id),
      {
        initialProps: { id: 0 } as { read?: BatchRecordsDto; id: number },
        wrapper: serverState(cache),
      },
    )

    expect(write).not.toHaveBeenCalled()
    rerender({ read: RECORDS, id: 1 })
    rerender({ read: RECORDS, id: 1 })
    expect(write.mock.calls).toEqual([['records', fixtureScope, TEST_IDS.batch, RECORDS]])
    rerender({ read: RECORDS, id: 2 })
    expect(write).toHaveBeenCalledTimes(2)
  })

  it('is not written while the page still shows an earlier history', () => {
    const write = vi.spyOn(snapshots, 'write').mockReturnValue(undefined)
    const gate = createWriteGate()
    gate.observeHistory('70000000-0000-4000-8000-000000000007')
    gate.observeHistory('70000000-0000-4000-8000-000000000008')
    renderHook(() => useSnapshotWriter('records', TEST_IDS.batch, RECORDS), {
      wrapper: serverState(cache, { gate }),
    })

    expect(gate.boundary()).toBe(true)
    expect(write).not.toHaveBeenCalled()
  })
})
