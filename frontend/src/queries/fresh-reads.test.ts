import { QueryObserver, type QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { deferred } from '#/test/deferred'
import { createServerQueryClient } from './client'
import { cancelVerified, freshReads, type FreshReadRegistry } from './fresh-reads'

const KEY = ['intake', 'batch']

describe('FreshReadRegistry', () => {
  let client: QueryClient
  let registry: FreshReadRegistry
  beforeEach(() => {
    client = createServerQueryClient()
    registry = freshReads(client)
    registry.attach()
  })
  afterEach(() => {
    registry.detach()
    client.clear()
  })

  const fetch = (read: () => Promise<unknown>, queryKey = KEY) =>
    client.fetchQuery({ queryKey, queryFn: registry.track(queryKey, read) })

  /** Starts a read the test settles itself. */
  const start = () => {
    const { promise, reject, resolve } = deferred<unknown>()
    const done = fetch(() => promise).catch((error: unknown) => error)

    return { done, reject, resolve }
  }

  const verified = (mountOrder: number | undefined) => registry.verified(KEY, mountOrder)

  it('is one per client', () => {
    expect(freshReads(client)).toBe(registry)
    expect(freshReads(createServerQueryClient())).not.toBe(registry)
  })

  it('verifies a read only for those who came before it started', async () => {
    const before = registry.nextOrder()
    await fetch(async () => 'one')
    const after = registry.nextOrder()

    expect(verified(before)).toBe(true)
    expect(verified(after)).toBe(false)
    expect(verified(undefined)).toBe(false)
    const first = registry.adoptedOrder(KEY)
    await fetch(async () => 'one')
    expect(registry.adoptedOrder(KEY)).toBeGreaterThan(first!)
    expect(verified(after)).toBe(true)
  })

  it('takes no cache write for a read', async () => {
    const before = registry.nextOrder()
    client.setQueryData(KEY, 'saved')
    expect(verified(before)).toBe(false)

    await fetch(async () => 'one')
    const read = registry.lastReadOrder(KEY)
    client.setQueryData(KEY, 'one')
    expect(verified(before)).toBe(false)
    // The last read is still known, though the cache no longer holds it.
    expect(registry.lastReadOrder(KEY)).toBe(read)
    expect(registry.unavailableSinceRead(KEY)).toBe(false)
  })

  it('still takes a read that lands after a cache write made while it ran', async () => {
    const before = registry.nextOrder()
    const read = start()
    client.setQueryData(KEY, 'saved')
    read.resolve('one')
    await read.done

    expect(verified(before)).toBe(true)
  })

  it('is unavailable from a failure until a later read', async () => {
    const before = registry.nextOrder()
    await fetch(async () => 'one')
    await fetch(() => Promise.reject(new Error('offline'))).catch(() => undefined)

    expect([verified(before), registry.unavailableSinceRead(KEY)]).toEqual([false, true])
    client.setQueryData(KEY, 'saved')
    expect(registry.unavailableSinceRead(KEY)).toBe(true)
    await fetch(async () => 'two')
    expect([verified(before), registry.unavailableSinceRead(KEY)]).toEqual([true, false])
  })

  it('is unavailable when a wait gave up, unless the read then lands', async () => {
    const read = start()
    registry.noteUnavailable(KEY)
    expect(registry.unavailableSinceRead(KEY)).toBe(true)
    read.resolve('late')
    await read.done
    expect(registry.unavailableSinceRead(KEY)).toBe(false)

    registry.noteUnavailable(KEY)
    expect(registry.unavailableSinceRead(KEY)).toBe(true)
  })

  it('never verifies a cancelled read, and keeps the one before it', async () => {
    const before = registry.nextOrder()
    await fetch(async () => 'one')
    const adopted = registry.adoptedOrder(KEY)
    const read = start()
    await cancelVerified(client, { queryKey: KEY })
    read.resolve('two')
    await read.done

    expect(client.getQueryData(KEY)).toBe('one')
    expect(registry.adoptedOrder(KEY)).toBe(adopted)
    expect(verified(before)).toBe(true)
    // A cancel is not a failure.
    expect(registry.unavailableSinceRead(KEY)).toBe(false)
  })

  it('is neither verified nor unavailable after a cancel', async () => {
    const before = registry.nextOrder()
    const read = start()
    await cancelVerified(client, { queryKey: KEY }, { revert: false })
    read.resolve('one')
    await read.done

    expect([verified(before), registry.unavailableSinceRead(KEY)]).toEqual([false, false])
  })

  it('takes no other change of the query’s state for a read', async () => {
    const before = registry.nextOrder()
    await fetch(async () => 'one')
    client.getQueryCache().find({ queryKey: KEY })?.setState({ data: 'other' })

    expect(verified(before)).toBe(false)
  })

  it('forgets a query the cache dropped, but not that it had failed', async () => {
    const before = registry.nextOrder()
    await fetch(() => Promise.reject(new Error('offline'))).catch(() => undefined)
    client.removeQueries({ queryKey: KEY })
    expect(registry.unavailableSinceRead(KEY)).toBe(true)
    await fetch(async () => 'one')
    client.removeQueries({ queryKey: KEY })
    expect(verified(before)).toBe(false)
  })

  it('takes back every proof at once, that of a read under way too', async () => {
    const before = registry.nextOrder()
    await fetch(async () => 'one')
    const version = registry.version()
    registry.revokeAllVerification()

    expect(verified(before)).toBe(false)
    expect(client.getQueryData(KEY)).toBe('one')
    expect(registry.version()).toBeGreaterThan(version)
    const read = start()
    registry.revokeAllVerification()
    read.resolve('two')
    await read.done
    expect(verified(before)).toBe(false)
    await fetch(async () => 'three')
    expect(verified(before)).toBe(true)
  })

  it('is settled after a hint only by a read that started after it', async () => {
    const before = registry.nextOrder()
    await fetch(async () => 'one')
    expect(registry.settledAfterHint(KEY, before)).toBe(true)
    registry.noteHint()
    expect(registry.settledAfterHint(KEY, before)).toBe(false)
    expect(registry.adoptedAfterHint(KEY)).toBe(false)

    await fetch(async () => 'two')
    expect(registry.settledAfterHint(KEY, before)).toBe(true)
    const newer = start()
    // The shown read is as new as the hint, but a command waits for the one under way.
    expect(registry.adoptedAfterHint(KEY)).toBe(true)
    expect(registry.settledAfterHint(KEY, before)).toBe(false)
    newer.resolve('three')
    await newer.done
    expect(registry.settledAfterHint(KEY, before)).toBe(true)
  })

  it('tells a loss of live coverage from a hint', async () => {
    expect(registry.adoptedAfterLoss(KEY)).toBe(true)
    await fetch(async () => 'one')
    registry.noteHint()
    expect(registry.adoptedAfterLoss(KEY)).toBe(true)
    registry.noteCoverageLost()
    expect(registry.adoptedAfterLoss(KEY)).toBe(false)
    expect(registry.adoptedAfterHint(KEY)).toBe(false)
    await fetch(async () => 'two')
    expect(registry.adoptedAfterLoss(KEY)).toBe(true)
  })

  it('holds a command until its own read lands, and again if coverage was lost', async () => {
    await fetch(async () => 'one')
    const request = registry.requestRead(KEY, async () => 'two')
    expect(request.ready()).toBe(false)
    await request.readAgain(new AbortController().signal)
    expect(client.getQueryData(KEY)).toBe('two')
    expect(request.ready()).toBe(true)

    // The channel notices the loss only when it is asked at dispatch.
    const stop = registry.watchCoverage(() => registry.noteCoverageLost())
    expect(request.ready()).toBe(false)
    stop()
    await request.readAgain(new AbortController().signal)
    expect(request.ready()).toBe(true)
  })

  it('leaves a newer coverage check in place when an older one goes', () => {
    const newer = vi.fn()
    const stopOlder = registry.watchCoverage(vi.fn())
    registry.watchCoverage(newer)
    stopOlder()
    registry.checkCoverage()

    expect(newer).toHaveBeenCalledTimes(1)
  })

  it('reads once more for an observer that joined a read already running', async () => {
    const read = vi.fn(async () => 'one')

    const observe = () => {
      const order = registry.nextOrder()
      const forget = registry.observe(KEY, Symbol('observer'), order)
      const stop = new QueryObserver(client, {
        queryKey: KEY,
        queryFn: registry.track(KEY, read),
        refetchOnMount: false,
      }).subscribe(() => {})

      return { order, leave: () => (forget(), stop()) }
    }

    const first = observe()
    const joined = observe()

    await vi.waitFor(() => expect(verified(joined.order)).toBe(true))
    expect(read).toHaveBeenCalledTimes(2)
    first.leave()
    joined.leave()
  })

  it('reads no more for one that left as the read landed', async () => {
    const read = vi.fn(async () => 'one')
    const stopFirst = new QueryObserver(client, {
      queryKey: KEY,
      queryFn: registry.track(KEY, read),
    }).subscribe(() => {})
    const forget = registry.observe(KEY, Symbol('joined'), registry.nextOrder())
    // It leaves after the read is adopted, and before the follow-up would start.
    const leave = registry.subscribe(() => queueMicrotask(forget))

    await vi.waitFor(() => expect(client.getQueryData(KEY)).toBe('one'))
    await Promise.resolve()
    expect(read).toHaveBeenCalledTimes(1)
    leave()
    stopFirst()
  })

  it('tells its listeners of each change until they leave, and verifies nothing once detached', async () => {
    const listener = vi.fn()
    const leave = registry.subscribe(listener)
    await fetch(async () => 'one')
    expect(listener).toHaveBeenCalledTimes(1)
    leave()
    registry.noteHint()
    expect(listener).toHaveBeenCalledTimes(1)

    registry.detach()
    const before = registry.nextOrder()
    await fetch(async () => 'two')
    expect(verified(before)).toBe(false)
  })
})
