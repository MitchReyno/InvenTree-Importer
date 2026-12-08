import { QueryObserver, type QueryClient, type QueryKey } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { deferred } from '#/test/deferred'
import { createServerQueryClient } from './client'
import { freshReads } from './fresh-reads'
import type { Relevance } from './live-relevance'

const keyA = ['intake', 'fixture', 'capture', 'a']
const keyB = ['intake', 'fixture', 'capture', 'b']

let client: QueryClient

/** An observer of a key whose reads the test settles one by one, in start order. */
function observe(queryKey: QueryKey) {
  const registry = freshReads(client)
  const pending: ReturnType<typeof deferred<string>>[] = []
  const mountOrder = registry.nextOrder()
  const observer = new QueryObserver(client, {
    queryKey,
    queryFn: registry.track(queryKey, () => {
      const next = deferred<string>()
      pending.push(next)
      return next.promise
    }),
  })
  const unsubscribe = observer.subscribe(() => undefined)
  return { observer, pending, mountOrder, unsubscribe }
}

/** A hint whose relevance applies to one key only. */
function only(queryKey: QueryKey, relevance: Relevance) {
  const hash = JSON.stringify(queryKey)
  return (candidate: QueryKey): Relevance =>
    JSON.stringify(candidate) === hash ? relevance : { command: false, display: false }
}

const COMMAND: Relevance = { command: true, display: true }
const DISPLAY: Relevance = { command: false, display: true }

async function settle(read: ReturnType<typeof deferred<string>>, value: string) {
  read.resolve(value)
  await vi.advanceTimersByTimeAsync(0)
}

beforeEach(() => {
  vi.useFakeTimers()
  client = createServerQueryClient()
  freshReads(client).attach()
})

afterEach(() => {
  freshReads(client).detach()
  client.clear()
  vi.useRealTimers()
})

test('a hint stamps only the keys it is relevant to', async () => {
  const registry = freshReads(client)
  const a = observe(keyA)
  const b = observe(keyB)
  await settle(a.pending[0], 'a1')
  await settle(b.pending[0], 'b1')

  registry.noteHint(only(keyA, COMMAND))

  expect(registry.settledAfterHint(keyA, a.mountOrder)).toBe(false)
  expect(registry.adoptedAfterHint(keyA)).toBe(false)
  expect(registry.settledAfterHint(keyB, b.mountOrder)).toBe(true)
  expect(registry.adoptedAfterHint(keyB)).toBe(true)
})

test('a display-only hint stales the display but neither fences the read nor moves commands', async () => {
  const registry = freshReads(client)
  const a = observe(keyA)

  // The first read is in flight when status traffic arrives; it still lands and verifies.
  registry.noteHint(only(keyA, DISPLAY))
  await settle(a.pending[0], 'a1')
  expect(registry.verified(keyA, a.mountOrder)).toBe(true)
  expect(registry.settledAfterHint(keyA, a.mountOrder)).toBe(true)
  expect(registry.adoptedAfterHint(keyA)).toBe(false)

  void a.observer.refetch()
  await settle(a.pending[1], 'a2')
  expect(registry.adoptedAfterHint(keyA)).toBe(true)
})

test('a command-relevant hint cancels the initial read, which never verifies', async () => {
  const registry = freshReads(client)
  const a = observe(keyA)

  registry.noteHint(only(keyA, COMMAND))
  await settle(a.pending[0], 'overtaken')

  expect(client.getQueryData(keyA)).toBeUndefined()
  expect(client.getQueryState(keyA)?.fetchStatus).toBe('idle')
  expect(registry.verified(keyA, a.mountOrder)).toBe(false)

  void a.observer.refetch()
  await settle(a.pending[1], 'after hint')
  expect(registry.verified(keyA, a.mountOrder)).toBe(true)
  expect(registry.settledAfterHint(keyA, a.mountOrder)).toBe(true)
})

test('a replacement started after a hint is never cancelled, and an overtaken one keeps the earlier proof', async () => {
  const registry = freshReads(client)
  const a = observe(keyA)
  await settle(a.pending[0], 'verified')

  registry.noteHint(only(keyA, COMMAND))
  void a.observer.refetch()
  expect(a.pending).toHaveLength(2)
  // A second relevant hint lands while the replacement runs: it isn't cancelled.
  registry.noteHint(only(keyA, COMMAND))
  await settle(a.pending[1], 'retained')

  expect(client.getQueryData(keyA)).toBe('retained')
  // Shown, but not current and no command proof; the earlier verification stands.
  expect(registry.adoptedAfterHint(keyA)).toBe(false)
  expect(registry.settledAfterHint(keyA, a.mountOrder)).toBe(false)
  expect(registry.verified(keyA, a.mountOrder)).toBe(true)

  void a.observer.refetch()
  await settle(a.pending[2], 'current')
  expect(registry.adoptedAfterHint(keyA)).toBe(true)
  expect(registry.settledAfterHint(keyA, a.mountOrder)).toBe(true)
})

test('coverage loss is a boundary for every key', async () => {
  const registry = freshReads(client)
  const a = observe(keyA)
  const b = observe(keyB)
  await settle(a.pending[0], 'a1')
  await settle(b.pending[0], 'b1')

  registry.noteCoverageLost()

  for (const [key, mountOrder] of [
    [keyA, a.mountOrder],
    [keyB, b.mountOrder],
  ] as const) {
    expect(registry.adoptedAfterHint(key)).toBe(false)
    expect(registry.settledAfterHint(key, mountOrder)).toBe(false)
    expect(registry.adoptedAfterLoss(key)).toBe(false)
    // Verification already established isn't revoked by a same-history boundary.
    expect(registry.verified(key, mountOrder)).toBe(true)
  }
})
