import type { QueryClient } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { deferred } from '#/test/deferred'
import { serverState } from '#/test/server-state'
import { createServerQueryClient } from './client'
import { freshReads } from './fresh-reads'
import { useReadAfterHint, useReadAfterLoss, useReadNewer } from './useReadAfterHint'

const KEY = ['batch']
const OTHER = ['records']

describe('following a tracked read', () => {
  let cache: QueryClient
  beforeEach(() => {
    cache = createServerQueryClient()
  })
  afterEach(() => cache.clear())

  const send = (read: () => Promise<string>, queryKey = KEY) =>
    cache
      .fetchQuery({ queryKey, queryFn: freshReads(cache).track(queryKey, read) })
      .catch(() => undefined)

  const fetch = (read: () => Promise<string>, queryKey = KEY) =>
    act(async () => void (await send(read, queryKey)))

  const follow = <T>(use: () => T) => renderHook(use, { wrapper: serverState(cache) }).result

  it('is after a hint once a read started since has landed', async () => {
    const shown = follow(() => useReadAfterHint(KEY, 'shown'))
    const settled = follow(() => useReadAfterHint(KEY, 'settled'))

    const both = () => [shown.current, settled.current]

    expect(both()).toEqual([false, false])
    await fetch(async () => 'one')
    expect(both()).toEqual([true, true])
    act(() => freshReads(cache).noteHint())
    expect(both()).toEqual([false, false])
    await fetch(async () => 'two')
    expect(both()).toEqual([true, true])

    // A refresh under way leaves what is shown, but not what a command may rely on.
    const read = deferred<string>()
    let running: Promise<unknown> | undefined
    await act(async () => {
      running = send(() => read.promise)
    })
    expect(both()).toEqual([true, false])
    await act(async () => {
      read.resolve('three')
      await running
    })
    expect(both()).toEqual([true, true])
    await fetch(() => Promise.reject(new Error('offline')))
    expect(both()).toEqual([false, false])
    expect(follow(() => useReadAfterHint(undefined, 'shown')).current).toBe(false)
  })

  it('is after a loss of coverage once read again', async () => {
    const after = follow(() => useReadAfterLoss(KEY))
    expect(after.current).toBe(true)
    await fetch(async () => 'one')
    act(() => freshReads(cache).noteCoverageLost())
    expect(after.current).toBe(false)
    await fetch(async () => 'two')
    expect(after.current).toBe(true)
  })

  it('is newer than another read by when each started', async () => {
    const newer = follow(() => useReadNewer(KEY, OTHER))
    expect(newer.current).toBe(false)
    await fetch(async () => 'one')
    expect(newer.current).toBe(true)
    await fetch(async () => 'one', OTHER)
    expect(newer.current).toBe(false)
    await fetch(async () => 'two')
    expect(newer.current).toBe(true)
    expect(follow(() => useReadNewer(undefined, OTHER)).current).toBe(false)
  })
})
