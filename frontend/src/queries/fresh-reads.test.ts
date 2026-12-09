import { QueryObserver, type QueryClient, type QueryKey } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { deferred } from '#/test/deferred'
import { createServerQueryClient } from './client'
import { cancelVerified, freshReads, readReplacingCancels } from './fresh-reads'
import { REPLACED_READ_WAIT_MS, ReadUnavailable } from './replaced-reads'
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

test('after the query is removed, a hint cancels the remounted first read again', async () => {
  const registry = freshReads(client)
  const first = observe(keyA)
  await settle(first.pending[0], 'a1')
  registry.noteHint(only(keyA, COMMAND))
  first.unsubscribe()
  client.removeQueries({ queryKey: keyA, exact: true })

  const again = observe(keyA)
  registry.noteHint(only(keyA, COMMAND))
  await settle(again.pending[0], 'overtaken')

  expect(client.getQueryData(keyA)).toBeUndefined()
  expect(registry.verified(keyA, again.mountOrder)).toBe(false)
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

test('an awaited reload overtaken by a relevant hint resolves only on a read started after it', async () => {
  const registry = freshReads(client)
  const a = observe(keyA)
  await settle(a.pending[0], 'a1')

  let resolved: string | undefined
  void readReplacingCancels({
    client,
    queryKey: keyA,
    after: registry.nextOrder(),
    read: async () => (await a.observer.refetch({ throwOnError: true })).data!,
    signal: new AbortController().signal,
  }).then((value) => (resolved = value))
  await vi.advanceTimersByTimeAsync(0)
  expect(a.pending).toHaveLength(2)

  // The reload started after the save, but a hint lands before it does: whether it is
  // cancelled or retained, it can't resolve the wait.
  registry.noteHint(only(keyA, COMMAND))
  await settle(a.pending[1], 'overtaken')
  await vi.advanceTimersByTimeAsync(200)
  expect(resolved).toBeUndefined()
  expect(a.pending).toHaveLength(3)

  await settle(a.pending[2], 'current')
  expect(resolved).toBe('current')
})

test('an awaited reload ignores a read that started before its minimum order', async () => {
  const registry = freshReads(client)
  const a = observe(keyA)
  await settle(a.pending[0], 'a1')
  // A read already running when the save lands is joined, but can't satisfy the reload.
  void a.observer.refetch()
  const after = registry.nextOrder()

  let resolved: string | undefined
  void readReplacingCancels({
    client,
    queryKey: keyA,
    after,
    read: async () => (await a.observer.refetch({ cancelRefetch: false })).data!,
    signal: new AbortController().signal,
  }).then((value) => (resolved = value))
  await settle(a.pending[1], 'before the save')
  expect(resolved).toBeUndefined()
  await settle(a.pending[2], 'after the save')
  expect(resolved).toBe('after the save')
})

test('an awaited reload retained past a later hint reads again rather than resolving on it', async () => {
  const registry = freshReads(client)
  const a = observe(keyA)
  await settle(a.pending[0], 'a1')
  registry.noteHint(only(keyA, COMMAND))

  let resolved: string | undefined
  void readReplacingCancels({
    client,
    queryKey: keyA,
    after: registry.nextOrder(),
    read: async () => (await a.observer.refetch({ throwOnError: true })).data!,
    signal: new AbortController().signal,
  }).then((value) => (resolved = value))
  await vi.advanceTimersByTimeAsync(0)

  // Started after the first hint, so the second leaves it running as retained data.
  registry.noteHint(only(keyA, COMMAND))
  await settle(a.pending[1], 'retained')
  expect(client.getQueryData(keyA)).toBe('retained')
  expect(resolved).toBeUndefined()
  expect(a.pending).toHaveLength(3)

  await settle(a.pending[2], 'current')
  expect(resolved).toBe('current')
})

test('a merged older page keeps the newest read adopted; a plain cache write does not', async () => {
  const registry = freshReads(client)
  const a = observe(keyA)
  await settle(a.pending[0], 'newest')

  registry.merge<string>(keyA, (held) => `${held} + older`)
  expect(client.getQueryData(keyA)).toBe('newest + older')
  expect(registry.adoptedAfterHint(keyA)).toBe(true)
  expect(registry.verified(keyA, a.mountOrder)).toBe(true)
  expect(registry.verifiedData(keyA)).toBe('newest + older')

  client.setQueryData(keyA, 'receipt')
  expect(registry.adoptedAfterHint(keyA)).toBe(false)
  expect(registry.verified(keyA, a.mountOrder)).toBe(false)
})

test('a read whose stream cursor covers a later hint is current for display, never for commands', async () => {
  const registry = freshReads(client)
  const keyed = ['intake', 'fixture', 'processing', 'b', 'activity']
  const stream = 'stream-b'
  const pending: ReturnType<
    typeof deferred<{ stream_cursor: { stream_id: string; sequence: string } }>
  >[] = []
  const observer = new QueryObserver(client, {
    queryKey: keyed,
    queryFn: registry.track(keyed, () => {
      const next = deferred<{ stream_cursor: { stream_id: string; sequence: string } }>()
      pending.push(next)
      return next.promise
    }),
  })
  const unsubscribe = observer.subscribe(() => undefined)
  pending[0].resolve({ stream_cursor: { stream_id: stream, sequence: '3' } })
  await vi.advanceTimersByTimeAsync(0)
  const status = only(keyed, { command: false, display: true })
  const session = only(keyed, COMMAND)
  registry.noteHint(session, false, { streamId: stream, sequence: 4n })
  void observer.refetch()

  // The read in flight was answered at sequence 6; a hint for 5 lands before it does.
  registry.noteHint(status, false, { streamId: stream, sequence: 5n })
  pending[1].resolve({ stream_cursor: { stream_id: stream, sequence: '6' } })
  await vi.advanceTimersByTimeAsync(0)
  expect(registry.adoptedAfterHint(keyed)).toBe(true)

  // A later hint it can't cover stales it.
  registry.noteHint(status, false, { streamId: stream, sequence: 7n })
  expect(registry.adoptedAfterHint(keyed)).toBe(false)

  // A post-hint replacement survives a command hint. Covered for display, it still isn't
  // settled after that hint.
  void observer.refetch()
  registry.noteHint(session, false, { streamId: stream, sequence: 8n })
  pending[2].resolve({ stream_cursor: { stream_id: stream, sequence: '8' } })
  await vi.advanceTimersByTimeAsync(0)
  expect(registry.adoptedAfterHint(keyed)).toBe(true)
  expect(registry.nonStatusCurrent(keyed)).toBe(true)
  expect(registry.settledAfterHint(keyed, 0)).toBe(false)

  // Another stream's hint, or a boundary, is never covered.
  registry.noteHint(status, false, { streamId: 'stream-c', sequence: 1n })
  expect(registry.adoptedAfterHint(keyed)).toBe(false)
  unsubscribe()
})

test('an awaited reload gives up at one deadline after its first overtaken result, however slow the next read', async () => {
  const registry = freshReads(client)
  const a = observe(keyA)
  await settle(a.pending[0], 'a1')
  // An earlier hint, so the reload's read is a replacement a later hint keeps, not cancels.
  registry.noteHint(only(keyA, COMMAND))
  // Reconciliation's read settles that hint, so no deadline runs when the reload starts.
  void a.observer.refetch()
  await settle(a.pending[1], 'after the earlier hint')

  let failure: unknown
  void readReplacingCancels({
    client,
    queryKey: keyA,
    after: registry.nextOrder(),
    read: async () => (await a.observer.refetch({ throwOnError: true })).data!,
    signal: new AbortController().signal,
  }).catch((error: unknown) => (failure = error))
  await vi.advanceTimersByTimeAsync(0)

  // Overtaken after 9 s, then the next read never lands.
  await vi.advanceTimersByTimeAsync(9_000)
  registry.noteHint(only(keyA, COMMAND))
  await settle(a.pending[2], 'retained')
  await vi.advanceTimersByTimeAsync(200)
  expect(a.pending).toHaveLength(4)
  await vi.advanceTimersByTimeAsync(9_700)
  expect(failure).toBeUndefined()
  await vi.advanceTimersByTimeAsync(200)
  expect(failure).toBeInstanceOf(ReadUnavailable)
  expect(registry.unavailableSinceRead(keyA)).toBe(true)

  // A result after the deadline doesn't revive the wait.
  await settle(a.pending[3], 'late')
  expect(failure).toBeInstanceOf(ReadUnavailable)
})

test('an awaited reload’s deadline runs from when its retained read is overtaken, not from its result', async () => {
  const registry = freshReads(client)
  const a = observe(keyA)
  await settle(a.pending[0], 'a1')
  registry.noteHint(only(keyA, COMMAND))
  // Reconciliation's read settles that hint, so no deadline runs when the reload starts.
  void a.observer.refetch()
  await settle(a.pending[1], 'after the earlier hint')

  let failure: unknown
  void readReplacingCancels({
    client,
    queryKey: keyA,
    after: registry.nextOrder(),
    read: async () => (await a.observer.refetch({ throwOnError: true })).data!,
    signal: new AbortController().signal,
  }).catch((error: unknown) => (failure = error))
  await vi.advanceTimersByTimeAsync(1_000)

  // Overtaken at 1 s; the retained read lands at 9 s and its replacement never does.
  registry.noteHint(only(keyA, COMMAND))
  await vi.advanceTimersByTimeAsync(8_000)
  await settle(a.pending[2], 'retained')
  expect(a.pending).toHaveLength(4)
  await vi.advanceTimersByTimeAsync(1_800)
  expect(failure).toBeUndefined()
  await vi.advanceTimersByTimeAsync(300)
  expect(failure).toBeInstanceOf(ReadUnavailable)
})

test('an awaited reload’s deadline runs from the hint that cancelled its read, through later replacements', async () => {
  const registry = freshReads(client)
  const a = observe(keyA)
  await settle(a.pending[0], 'a1')

  let failure: unknown
  void readReplacingCancels({
    client,
    queryKey: keyA,
    after: registry.nextOrder(),
    read: async () => (await a.observer.refetch({ throwOnError: true })).data!,
    signal: new AbortController().signal,
  }).catch((error: unknown) => (failure = error))
  await vi.advanceTimersByTimeAsync(0)

  // Cancelled at 0 s; its replacement is overtaken at 8 s, lands at 9 s, and the next never does.
  registry.noteHint(only(keyA, COMMAND))
  await vi.advanceTimersByTimeAsync(200)
  expect(a.pending).toHaveLength(3)
  await vi.advanceTimersByTimeAsync(7_800)
  registry.noteHint(only(keyA, COMMAND))
  await vi.advanceTimersByTimeAsync(1_000)
  await settle(a.pending[2], 'retained')
  expect(a.pending).toHaveLength(4)
  await vi.advanceTimersByTimeAsync(800)
  expect(failure).toBeUndefined()
  await vi.advanceTimersByTimeAsync(300)
  expect(failure).toBeInstanceOf(ReadUnavailable)

  await settle(a.pending[3], 'late')
  expect(failure).toBeInstanceOf(ReadUnavailable)
})

test('a removed query keeps no payload for awaited reloads', async () => {
  const registry = freshReads(client)
  const a = observe(keyA)
  await settle(a.pending[0], 'a1')
  expect(registry.readSince(keyA, 0)).toEqual({ data: 'a1' })

  a.unsubscribe()
  client.removeQueries({ queryKey: keyA, exact: true })
  expect(registry.readSince(keyA, 0)).toBeUndefined()
})

test('an awaited reload returns its read’s own data, not a receipt written before it resolved', async () => {
  const registry = freshReads(client)
  const a = observe(keyA)
  await settle(a.pending[0], 'a1')
  // Another view writes its receipt as soon as a read lands.
  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (event.type === 'updated' && event.action.type === 'success' && !event.action.manual) {
      client.setQueryData(keyA, 'receipt')
    }
  })

  let resolved: string | undefined
  void readReplacingCancels({
    client,
    queryKey: keyA,
    after: registry.nextOrder(),
    read: async () => (await a.observer.refetch()).data!,
    signal: new AbortController().signal,
  }).then((value) => (resolved = value))
  await settle(a.pending[1], 'read after the save')
  expect(client.getQueryData(keyA)).toBe('receipt')
  expect(resolved).toBe('read after the save')
  unsubscribe()
})

test('a watched key a hint leaves without a qualifying read reads unavailable 10 s after it, not after later hints', async () => {
  const registry = freshReads(client)
  const a = observe(keyA)
  await settle(a.pending[0], 'a1')

  registry.noteHint(only(keyA, COMMAND))
  await vi.advanceTimersByTimeAsync(5_000)
  registry.noteHint(only(keyA, COMMAND))
  await vi.advanceTimersByTimeAsync(4_900)
  expect(registry.unavailableSinceRead(keyA)).toBe(false)
  await vi.advanceTimersByTimeAsync(200)
  expect(registry.unavailableSinceRead(keyA)).toBe(true)

  void a.observer.refetch()
  await settle(a.pending[1], 'after the hints')
  expect(registry.unavailableSinceRead(keyA)).toBe(false)
  expect(registry.settledAfterHint(keyA, a.mountOrder)).toBe(true)
})

test('a qualifying read in time ends the deadline, and an unwatched key gets none', async () => {
  const registry = freshReads(client)
  const a = observe(keyA)
  const b = observe(keyB)
  await settle(a.pending[0], 'a1')
  await settle(b.pending[0], 'b1')
  b.unsubscribe()

  registry.noteHint()
  void a.observer.refetch()
  await vi.advanceTimersByTimeAsync(2_000)
  await settle(a.pending[1], 'in time')
  await vi.advanceTimersByTimeAsync(20_000)
  expect(registry.unavailableSinceRead(keyA)).toBe(false)
  expect(registry.unavailableSinceRead(keyB)).toBe(false)
})

test('an overtaken read landing after the deadline does not end the unavailability', async () => {
  const registry = freshReads(client)
  const a = observe(keyA)
  await settle(a.pending[0], 'a1')
  registry.noteHint(only(keyA, COMMAND))
  void a.observer.refetch()
  await settle(a.pending[1], 'after the first hint')

  void a.observer.refetch()
  registry.noteHint(only(keyA, COMMAND))
  await vi.advanceTimersByTimeAsync(10_100)
  expect(registry.unavailableSinceRead(keyA)).toBe(true)
  await settle(a.pending[2], 'overtaken')
  expect(registry.unavailableSinceRead(keyA)).toBe(true)
})

test('a reload joining a read a hint already overtook gives up 10 s after joining it', async () => {
  const registry = freshReads(client)
  // Nothing observes the key, so the hint arms no deadline; the reload's join does.
  const pending: ReturnType<typeof deferred<string>>[] = []
  const queryFn = registry.track(keyA, () => {
    const next = deferred<string>()
    pending.push(next)
    return next.promise
  })

  const fetch = () => client.fetchQuery({ queryKey: keyA, queryFn })

  void fetch()
  pending[0].resolve('first')
  await vi.advanceTimersByTimeAsync(0)
  registry.noteHint(only(keyA, COMMAND))
  void fetch().catch(() => undefined)
  // A later hint keeps that read but overtakes it, so it can't satisfy a reload.
  registry.noteHint(only(keyA, COMMAND))
  await vi.advanceTimersByTimeAsync(5_000)

  let failure: unknown
  void readReplacingCancels({
    client,
    queryKey: keyA,
    read: fetch,
    signal: new AbortController().signal,
  }).catch((error: unknown) => (failure = error))
  await vi.advanceTimersByTimeAsync(9_900)
  expect(pending).toHaveLength(2)
  expect(failure).toBeUndefined()
  await vi.advanceTimersByTimeAsync(200)
  expect(failure).toBeInstanceOf(ReadUnavailable)
})

test('one expired deadline fails every reload waiting on it', async () => {
  const registry = freshReads(client)
  const a = observe(keyA)
  await settle(a.pending[0], 'a1')

  const reload = () =>
    readReplacingCancels({
      client,
      queryKey: keyA,
      after: registry.nextOrder(),
      read: async () => (await a.observer.refetch({ throwOnError: true })).data!,
      signal: new AbortController().signal,
    }).catch((error: unknown) => error)

  const first = reload()
  const second = reload()
  await vi.advanceTimersByTimeAsync(0)
  registry.noteHint(only(keyA, COMMAND))
  await vi.advanceTimersByTimeAsync(10_100)
  expect(await first).toBeInstanceOf(ReadUnavailable)
  expect(await second).toBeInstanceOf(ReadUnavailable)
  expect(registry.unavailableSinceRead(keyA)).toBe(true)
})

/** A deterministic random source, so a failing seed replays exactly. */
function seededRandom(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296
    return state / 4294967296
  }
}

type Step = 'hint' | 'status' | 'refetch' | 'settle' | 'covered' | 'fail' | 'reload' | 'advance'
const STEPS: Step[] = [
  'hint',
  'status',
  'refetch',
  'settle',
  'covered',
  'fail',
  'reload',
  'advance',
  'advance',
]

type Cursored = { stream_cursor: { stream_id: string; sequence: string } }

test('seeded sequences: each gate and each reload is met by start order within its own bound', async () => {
  const stream = 'stream-a'
  for (let seed = 1; seed <= 80; seed += 1) {
    client.clear()
    freshReads(client).detach()
    client = createServerQueryClient()
    const registry = freshReads(client)
    registry.attach()
    const random = seededRandom(seed)
    const pending: ReturnType<typeof deferred<Cursored>>[] = []
    const observer = new QueryObserver(client, {
      queryKey: keyA,
      queryFn: registry.track(keyA, () => {
        const next = deferred<Cursored>()
        pending.push(next)
        return next.promise
      }),
    })
    const unsubscribe = observer.subscribe(() => undefined)
    let next = 0
    let head = 0n
    const log: string[] = []
    // When the mounted gate's command cutoff first went unmet by start order.
    let unmetSince: number | undefined
    const reloads: { firstHint?: number; outcome?: 'resolved' | 'failed'; at?: number }[] = []

    const answer = (sequence: bigint): Cursored => ({
      stream_cursor: { stream_id: stream, sequence: String(sequence) },
    })

    try {
      for (let step = 0; step < 50; step += 1) {
        const kind = STEPS[Math.floor(random() * STEPS.length)]
        const now = Date.now()
        log.push(kind)
        switch (kind) {
          case 'hint':
          case 'status':
            head += 1n
            registry.noteHint(only(keyA, kind === 'hint' ? COMMAND : DISPLAY), false, {
              streamId: stream,
              sequence: head,
            })
            if (kind === 'hint') {
              unmetSince ??= now
              for (const reload of reloads) {
                if (reload.outcome === undefined) {
                  reload.firstHint ??= now
                }
              }
            }
            break
          case 'refetch':
            void observer.refetch({ cancelRefetch: false })
            break
          case 'settle':
          case 'covered':
          case 'fail': {
            const read = pending[next]
            if (read) {
              next += 1
              if (kind === 'fail') {
                read.reject(new Error('offline'))
              } else {
                // A covered answer's cursor reaches every hint so far: current for display only.
                read.resolve(answer(kind === 'covered' ? head : 0n))
              }
            }
            break
          }
          case 'reload': {
            const reload: (typeof reloads)[number] = {}
            reloads.push(reload)
            void readReplacingCancels({
              client,
              queryKey: keyA,
              after: registry.nextOrder(),
              read: async () =>
                (await observer.refetch({ throwOnError: true, cancelRefetch: false })).data!,
              signal: new AbortController().signal,
            }).then(
              () => Object.assign(reload, { outcome: 'resolved', at: Date.now() }),
              () => Object.assign(reload, { outcome: 'failed', at: Date.now() }),
            )
            break
          }
          case 'advance':
            await vi.advanceTimersByTimeAsync(Math.floor(random() * 4_000))
            break
        }
        await vi.advanceTimersByTimeAsync(0)
        if (registry.adoptedAfterCommand(keyA)) {
          unmetSince = undefined
        }
        const at = Date.now()
        if (unmetSince !== undefined && at - unmetSince > REPLACED_READ_WAIT_MS) {
          expect(registry.unavailableSinceRead(keyA), 'shown key past its deadline').toBe(true)
        }
        for (const reload of reloads) {
          if (reload.firstHint === undefined) {
            continue
          }
          if (at - reload.firstHint > REPLACED_READ_WAIT_MS) {
            expect(reload.outcome, 'reload past its bound').toBeDefined()
          }
          if (reload.outcome === 'resolved') {
            expect(reload.at! - reload.firstHint, 'reload resolved after its bound').toBeLessThan(
              REPLACED_READ_WAIT_MS,
            )
          }
        }
      }
    } catch (error) {
      throw new Error(`Seed ${seed} failed after [${log.join(', ')}]: ${String(error)}`, {
        cause: error,
      })
    } finally {
      unsubscribe()
    }
  }
})

test('a key nothing shows or awaits when its deadline ends is not marked unavailable', async () => {
  const registry = freshReads(client)
  const a = observe(keyA)
  await settle(a.pending[0], 'a1')
  registry.noteHint(only(keyA, COMMAND))
  await vi.advanceTimersByTimeAsync(5_000)
  a.unsubscribe()
  await vi.advanceTimersByTimeAsync(5_100)
  // A page that mounts it later reads it fresh rather than showing a failure.
  expect(registry.unavailableSinceRead(keyA)).toBe(false)
})

test('a read whose cursor covers the hints, but started before one, does not end the command deadline', async () => {
  const registry = freshReads(client)
  const stream = 'stream-a'
  const pending: ReturnType<typeof deferred<Cursored>>[] = []
  const observer = new QueryObserver(client, {
    queryKey: keyA,
    queryFn: registry.track(keyA, () => {
      const next = deferred<Cursored>()
      pending.push(next)
      return next.promise
    }),
  })
  const unsubscribe = observer.subscribe(() => undefined)
  pending[0].resolve({ stream_cursor: { stream_id: stream, sequence: '1' } })
  await vi.advanceTimersByTimeAsync(0)

  registry.noteHint(only(keyA, COMMAND), false, { streamId: stream, sequence: 2n })
  void observer.refetch()
  registry.noteHint(only(keyA, COMMAND), false, { streamId: stream, sequence: 3n })
  pending[1].resolve({ stream_cursor: { stream_id: stream, sequence: '3' } })
  await vi.advanceTimersByTimeAsync(0)
  expect(registry.nonStatusCurrent(keyA)).toBe(true)
  expect(registry.adoptedAfterCommand(keyA)).toBe(false)

  await vi.advanceTimersByTimeAsync(10_100)
  expect(registry.unavailableSinceRead(keyA)).toBe(true)
  // Another covered read that started before the last hint doesn't end it either.
  void observer.refetch()
  await vi.advanceTimersByTimeAsync(0)
  expect(registry.unavailableSinceRead(keyA)).toBe(true)
  unsubscribe()
})

test("a reload's own bound expiring leaves a read that met the shown gate in place", async () => {
  const registry = freshReads(client)
  const a = observe(keyA)
  await settle(a.pending[0], 'a1')
  registry.noteHint(only(keyA, COMMAND))
  void a.observer.refetch()
  await vi.advanceTimersByTimeAsync(0)

  // A retry joins that read, but needs one started after it.
  let failure: unknown
  void readReplacingCancels({
    client,
    queryKey: keyA,
    after: registry.nextOrder(),
    read: async () =>
      (await a.observer.refetch({ throwOnError: true, cancelRefetch: false })).data!,
    signal: new AbortController().signal,
  }).catch((error: unknown) => (failure = error))
  await vi.advanceTimersByTimeAsync(0)
  await settle(a.pending[1], 'meets the gate')
  expect(registry.settledAfterHint(keyA, a.mountOrder)).toBe(true)
  expect(a.pending).toHaveLength(3)

  await vi.advanceTimersByTimeAsync(10_100)
  expect(failure).toBeInstanceOf(ReadUnavailable)
  expect(registry.unavailableSinceRead(keyA)).toBe(false)
  expect(registry.settledAfterHint(keyA, a.mountOrder)).toBe(true)
})

test('a reload past its bound fails, even when a qualifying read lands before the timer runs', async () => {
  const registry = freshReads(client)
  const a = observe(keyA)
  await settle(a.pending[0], 'a1')
  // An earlier hint and its read, so a later hint keeps the reload's read rather than cancelling it.
  registry.noteHint(only(keyA, COMMAND))
  void a.observer.refetch()
  await settle(a.pending[1], 'after the first hint')
  let failure: unknown
  let result: unknown
  void readReplacingCancels({
    client,
    queryKey: keyA,
    after: registry.nextOrder(),
    read: async () => (await a.observer.refetch({ throwOnError: true })).data!,
    signal: new AbortController().signal,
  }).then(
    (data) => (result = data),
    (error: unknown) => (failure = error),
  )
  await vi.advanceTimersByTimeAsync(0)
  // A hint overtakes the reload's read: its bound starts now.
  registry.noteHint(only(keyA, COMMAND))
  await settle(a.pending[2], 'overtaken')
  expect(a.pending).toHaveLength(4)

  // A background tab: the clock passes the bound, but the timer hasn't run yet.
  const now = performance.now()
  const clock = vi.spyOn(performance, 'now').mockReturnValue(now + 10_001)
  onTestFinished(() => clock.mockRestore())
  await settle(a.pending[3], 'qualifying, but late')
  expect(result).toBeUndefined()
  expect(failure).toBeInstanceOf(ReadUnavailable)
})

test('a cancel with no hint leaves a gate whose cutoff is met without a deadline', async () => {
  const registry = freshReads(client)
  const a = observe(keyA)
  await settle(a.pending[0], 'a1')
  void a.observer.refetch()
  await cancelVerified(client, { queryKey: keyA }, { silent: true })
  await vi.advanceTimersByTimeAsync(10_100)
  expect(registry.unavailableSinceRead(keyA)).toBe(false)
  expect(registry.settledAfterHint(keyA, a.mountOrder)).toBe(true)
})
