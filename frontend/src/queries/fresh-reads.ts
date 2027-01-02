import {
  hashKey,
  isCancelledError,
  type QueryCacheNotifyEvent,
  type QueryClient,
  type QueryFilters,
  type QueryFunctionContext,
  type QueryKey,
} from '@tanstack/react-query'
import type { Relevance } from './live-relevance'
import {
  awaitReadReplacingCancels,
  ReadAbandoned,
  ReadUnavailable,
  REPLACED_READ_WAIT_MS,
  type ReplacedReadOptions,
} from './replaced-reads'

/** A request a key's query function started: its number for that key and its global start order. */
interface Request {
  generation: number
  startOrder: number
  /** A command-relevant hint arrived while it ran, so it can be retained but never verify. */
  overtaken?: boolean
  /** It published, failed or was cancelled; a request begun before that replaces it. */
  settled?: boolean
}

/** A stream position a hint announced, or a read's response carried. */
export interface StreamCursor {
  streamId: string
  sequence: bigint
}

/** A relevant hint a key's adopted read may cover by cursor, for display only. */
interface StampedHint {
  order: number
  display: boolean
  command: boolean
  cursor?: StreamCursor
}

/** Past this many uncovered hints a key stops tracking them and needs a read after them. */
const MAX_STAMPED_HINTS = 256

/** The batch stream cursor a read's data carries (`stream_cursor`, or a snapshot's `cursor`). */
function cursorOf(data: unknown): StreamCursor | undefined {
  if (typeof data !== 'object' || data === null) {
    return undefined
  }
  const record = data as { stream_cursor?: unknown; cursor?: unknown }
  const raw = (record.stream_cursor ?? record.cursor) as
    { stream_id?: unknown; sequence?: unknown } | undefined
  if (typeof raw?.stream_id !== 'string' || typeof raw.sequence !== 'string') {
    return undefined
  }
  return { streamId: raw.stream_id, sequence: BigInt(raw.sequence) }
}

/** Every read is relevant: what an unscoped hint means. */
const EVERY_READ = (): Relevance => ({ command: true, display: true })

/** An awaited reload: its own cutoff, and its bound once its read is overtaken, replaced or ineligible. */
interface Waiter {
  after: number
  onExpire: () => void
  /** `performance.now()` deadline; set once, never extended. */
  dueAt?: number
  timer?: ReturnType<typeof setTimeout>
  /** It awaits a read already out, which another request can replace. */
  reading?: boolean
}

/** A reload's handle on its registry-owned bound. */
export interface ReloadWait {
  release: () => void
  /** Whether its bound has passed, whether or not the timer has run yet. */
  expired: () => boolean
  /** It started or joined a read: a read that can't qualify starts its bound now. */
  joined: () => void
  /** Its read settled without qualifying: its bound starts, if not already running. */
  unqualified: () => void
}

interface KeyEntry {
  queryKey: QueryKey
  generations: number
  /** The newest request started; only its result can be adopted. */
  newest?: Request
  cancelled: Set<number>
  /** The newest request's result, returned and waiting for its cache update. */
  produced?: number
  /** The request whose result the cache holds, while no manual write, failure or pause has replaced it. */
  adopted?: Request
  /** The newest adopted request that verifies commands: one no relevant hint overtook. */
  verifiedRead?: Request
  /** The data that verifying read put in the cache, for commands that act on verified inputs. */
  verifiedData?: unknown
  /** The order of the latest hint relevant to this key's commands; revisionless gates wait on it. */
  commandStamp: number
  /** The key's one availability deadline while a command cutoff is unsatisfied and it's watched. */
  overdue?: ReturnType<typeof setTimeout>
  /** That deadline's `performance.now()` time, which holds even while its timer runs late. */
  overdueAt?: number
  /** The deadline expired and no read has met the command cutoff since: the key reads unavailable. */
  overdueExpired?: boolean
  /** The order of the latest hint relevant to what this key displays. */
  displayStamp: number
  /** The latest `ready`, reset or coverage loss: only a read started after it counts as current. */
  startBoundary: number
  /** The key's first command-relevant stamp: the fence never cancels a read started after it. */
  firstCommandStamp: number
  /**
   * The data the last adopted network read returned; a later cache write doesn't replace it.
   * Dropped when the query is removed.
   */
  lastReadData?: unknown
  /** Relevant hints since the adopted read started, for cursor coverage. */
  hints: StampedHint[]
  /** The newest hint dropped from `hints` to bound it: no read started before it is covered. */
  hintsLostAt?: number
  /** The data that result put in the cache; a state change keeps the proof only if it restores it. */
  adoptedData?: unknown
  /** The query's data update count at the last manual write, to tell which write is newest. */
  manualUpdate?: number
  /** `cancel` is running, so a state change restoring the adopted data is its revert. */
  expectRevert?: boolean
  /** `merge` is writing, so this cache write extends the adopted read rather than replacing it. */
  merging?: boolean
  /** The start order of the last network read adopted; a cache write, failure or pause keeps it. */
  lastRead?: number
  /** When the key last failed, paused or was reported unavailable, in the shared order. */
  failedAt?: number
  /** The start order of the last request that failed or paused. */
  failedStart?: number
  /** Each mounted observer's mount order. */
  observers: Map<symbol, number>
  followUpScheduled: boolean
}

/**
 * Which cached reads came from an HTTP request, per query key, so commands can tell a verified read
 * from a cache write, a restored snapshot or an older request. One registry belongs to one
 * `QueryClient`, and so to one server scope: a scope change starts a new registry.
 *
 * Orders are one counter shared by request starts, observer mounts and live hints, so "started
 * after" compares any two of them.
 */
export class FreshReadRegistry {
  readonly #client: QueryClient
  readonly #entries = new Map<string, KeyEntry>()
  readonly #listeners = new Set<() => void>()
  /** Awaited reloads per key hash, each with its own cutoff and bound. */
  readonly #waiters = new Map<string, Set<Waiter>>()
  #order = 0
  #lastLoss = 0
  #version = 0
  #coverageCheck: (() => void) | undefined

  #unsubscribeCache: (() => void) | null = null

  constructor(client: QueryClient) {
    this.#client = client
  }

  /**
   * Follows the client's cache. The client's owner attaches it before any read can start (a layout
   * Effect, ahead of TanStack's own subscription) and detaches it when the client's lifetime ends.
   */
  attach() {
    this.#unsubscribeCache ??= this.#client
      .getQueryCache()
      .subscribe((event) => this.#onCacheEvent(event))
  }

  detach() {
    this.#unsubscribeCache?.()
    this.#unsubscribeCache = null
    for (const entry of this.#entries.values()) {
      this.#clearOverdue(entry)
    }
    for (const waiters of this.#waiters.values()) {
      for (const waiter of waiters) {
        clearTimeout(waiter.timer)
      }
    }
  }

  /** A position in the shared order, taken when an observer mounts or a request starts. */
  nextOrder() {
    this.#order += 1
    return this.#order
  }

  /** Changes on every adoption, clear or hint, for `useSyncExternalStore`. */
  version() {
    return this.#version
  }

  subscribe(listener: () => void) {
    this.#listeners.add(listener)
    return () => {
      this.#listeners.delete(listener)
    }
  }

  /** Wraps a query function so each request it starts is numbered and its result attributed. */
  track<T>(
    queryKey: QueryKey,
    read: (context: QueryFunctionContext) => Promise<T>,
  ): (context: QueryFunctionContext) => Promise<T> {
    const hash = hashKey(queryKey)

    return async (context) => {
      const request = this.#begin(hash, queryKey)
      const data = await read(context)
      this.#produced(hash, request.generation)
      return data
    }
  }

  /** Mounts an observer of a key; the returned cleanup unmounts it. */
  observe(queryKey: QueryKey, observer: symbol, mountOrder: number) {
    const hash = hashKey(queryKey)
    this.#entry(hash, queryKey).observers.set(observer, mountOrder)

    return () => {
      this.#entries.get(hash)?.observers.delete(observer)
    }
  }

  /** The adopted request's start order: a new value for each verified read, even of equal data. */
  adoptedOrder(queryKey: QueryKey) {
    return this.#entries.get(hashKey(queryKey))?.adopted?.startOrder
  }

  /**
   * Revokes verification proof across every tracked key without discarding cached data, so a
   * restored-history boundary keeps old reads on screen for comparison without treating them as
   * command-authoritative.
   */
  revokeAllVerification() {
    let changed = false
    for (const entry of this.#entries.values()) {
      if (entry.newest !== undefined) {
        entry.cancelled.add(entry.newest.generation)
      }
      if (
        entry.adopted !== undefined ||
        entry.verifiedRead !== undefined ||
        entry.adoptedData !== undefined ||
        entry.produced !== undefined
      ) {
        entry.adopted = undefined
        entry.verifiedRead = undefined
        entry.verifiedData = undefined
        entry.adoptedData = undefined
        entry.produced = undefined
        changed = true
      }
    }
    if (changed) {
      this.#changed()
    }
  }

  /**
   * The key's last adopted network read, if it started after both `after` and the key's latest
   * command-relevant hint and boundary: what an awaited reload may resolve on. It returns that
   * read's own data, so a cache write made since is never returned under the read's proof.
   */
  readSince(queryKey: QueryKey, after: number): { data: unknown } | undefined {
    const entry = this.#entries.get(hashKey(queryKey))
    const lastRead = entry?.lastRead
    // A read started before the key's latest command stamp is the one a hint overtook.
    const qualifies =
      lastRead !== undefined &&
      entry!.lastReadData !== undefined &&
      lastRead > after &&
      lastRead > entry!.commandStamp &&
      lastRead > entry!.startBoundary
    return qualifies ? { data: entry!.lastReadData } : undefined
  }

  /**
   * Whether the key's non-status fields are current: its adopted read started after both the
   * key's latest command-relevant hint and its start-order boundary. Status-only traffic never
   * makes this false.
   */
  nonStatusCurrent(queryKey: QueryKey) {
    const entry = this.#entries.get(hashKey(queryKey))
    const adopted = entry?.adopted
    if (entry === undefined || adopted === undefined) {
      return false
    }
    if (adopted.startOrder <= entry.startBoundary) {
      return false
    }
    return adopted.startOrder > entry.commandStamp || this.#covered(entry, 'command')
  }

  /**
   * Whether the adopted read's own stream cursor covers every hint of this kind that landed after
   * it started: same stream, at or past the hint's sequence. Display currency only; command gates
   * and boundaries keep start order.
   */
  #covered(entry: KeyEntry, kind: 'display' | 'command') {
    const adopted = entry.adopted
    if (adopted === undefined || (entry.hintsLostAt ?? 0) > adopted.startOrder) {
      return false
    }
    const cursor = cursorOf(entry.adoptedData)
    return entry.hints
      .filter((hint) => hint[kind] && hint.order > adopted.startOrder)
      .every(
        (hint) =>
          cursor !== undefined &&
          hint.cursor !== undefined &&
          hint.cursor.streamId === cursor.streamId &&
          cursor.sequence >= hint.cursor.sequence,
      )
  }

  /**
   * Writes data that only adds to the adopted read, such as an older history page, keeping that
   * read's proof. Any other cache write replaces the proof.
   */
  merge<T>(queryKey: QueryKey, updater: (held: T | undefined) => T | undefined) {
    const entry = this.#entries.get(hashKey(queryKey))
    if (entry) {
      entry.merging = true
    }
    try {
      this.#client.setQueryData<T>(queryKey, updater)
    } finally {
      if (entry) {
        entry.merging = false
      }
    }
  }

  /** Whether the read on screen is the verifying one, not a retained read a hint overtook. */
  showsVerified(queryKey: QueryKey) {
    const entry = this.#entries.get(hashKey(queryKey))
    return entry?.adopted !== undefined && entry.adopted === entry.verifiedRead
  }

  /** The data of the key's verifying read, kept apart from a later retained read on screen. */
  verifiedData<T>(queryKey: QueryKey): T | undefined {
    return this.#entries.get(hashKey(queryKey))?.verifiedData as T | undefined
  }

  /** When the key's verifying read started, in the order `nextOrder` gives. */
  verifiedOrder(queryKey: QueryKey) {
    return this.#entries.get(hashKey(queryKey))?.verifiedRead?.startOrder
  }

  /** Whether the key's query function goes through `track`, so `noteHint` fences its requests. */
  tracked(queryKey: QueryKey) {
    return (this.#entries.get(hashKey(queryKey))?.generations ?? 0) > 0
  }

  /**
   * Whether the key holds a verifying result whose request started after this observer mounted:
   * one no command-relevant hint overtook. A later overtaken read shown as retained data doesn't
   * revoke it.
   */
  verified(queryKey: QueryKey, mountOrder: number | undefined) {
    const entry = this.#entries.get(hashKey(queryKey))
    const verifiedRead = entry?.verifiedRead
    return (
      !this.#pastDue(entry) &&
      mountOrder !== undefined &&
      verifiedRead !== undefined &&
      verifiedRead.startOrder > mountOrder
    )
  }

  /**
   * Whether a verified result's request also started after the last command-relevant hint, so a
   * command that carries no revision acts on state at least as new as the newest change the app
   * heard of. A display-only refetch in flight keeps it; a failure, pause or cache write clears it.
   */
  settledAfterHint(queryKey: QueryKey, mountOrder: number | undefined) {
    const entry = this.#entries.get(hashKey(queryKey))
    const adopted = entry?.adopted
    if (entry === undefined || adopted === undefined) {
      return false
    }
    return (
      this.verified(queryKey, mountOrder) &&
      adopted === entry.verifiedRead &&
      adopted.startOrder > entry.commandStamp
    )
  }

  /**
   * Whether the cache's adopted read of a key started after the last live hint, even while a newer
   * read is in flight, so a display can tell a read that predates the newest change from one
   * that is only being refreshed.
   */
  adoptedAfterHint(queryKey: QueryKey) {
    const entry = this.#entries.get(hashKey(queryKey))
    const adopted = entry?.adopted
    if (entry === undefined || adopted === undefined) {
      return false
    }
    if (adopted.startOrder <= entry.startBoundary) {
      return false
    }
    return adopted.startOrder > entry.displayStamp || this.#covered(entry, 'display')
  }

  /** The key's last live hint, as an order: a new value means what it reads may have changed. */
  lastHint(queryKey: QueryKey) {
    return this.#entries.get(hashKey(queryKey))?.displayStamp ?? 0
  }

  /** Whether the adopted read started after the key's command cutoff and last boundary. */
  adoptedAfterCommand(queryKey: QueryKey) {
    const entry = this.#entries.get(hashKey(queryKey))
    const adopted = entry?.adopted
    return (
      adopted !== undefined &&
      adopted.startOrder > entry!.commandStamp &&
      adopted.startOrder > entry!.startBoundary
    )
  }

  /**
   * Whether a request started after the last relevant hint has failed or paused since the last
   * adopted read: reading again at once would only repeat it, so reconciliation leaves the retry
   * to the read's owner.
   */
  failedAfterHint(queryKey: QueryKey) {
    const entry = this.#entries.get(hashKey(queryKey))
    if (entry?.failedStart === undefined || !this.unavailableSinceRead(queryKey)) {
      return false
    }
    return entry.failedStart > entry.displayStamp && entry.failedStart > entry.startBoundary
  }

  /**
   * Whether the key failed, paused or was reported unavailable since its last adopted network read,
   * so it stays unavailable until a read that started after the failure lands; a cache write
   * never clears it.
   */
  unavailableSinceRead(queryKey: QueryKey) {
    const entry = this.#entries.get(hashKey(queryKey))
    return (
      entry?.overdueExpired === true ||
      this.#pastDue(entry) ||
      (entry?.failedAt !== undefined && entry.failedAt > (entry.lastRead ?? 0))
    )
  }

  /** The last adopted network read of a key, by start order; a cache write or failure keeps it. */
  lastReadOrder(queryKey: QueryKey) {
    return this.#entries.get(hashKey(queryKey))?.lastRead
  }

  /**
   * Holds a command with no revision until the cache adopts a read of this key that started after
   * this call and after the last live hint. `readAgain` starts that read itself, so it needs no
   * mounted page; `ready()` checks again at dispatch.
   */
  requestRead<T>(queryKey: QueryKey, read: () => Promise<T>): ReadRequest {
    const requested = this.nextOrder()

    const ready = () => {
      this.checkCoverage()
      const state = this.#client.getQueryState(queryKey)
      return state?.status === 'success' && this.settledAfterHint(queryKey, requested)
    }

    const readAgain = async (signal: AbortSignal) => {
      await readReplacingCancels({
        client: this.#client,
        queryKey,
        after: requested,
        read: () =>
          this.#client.fetchQuery({
            queryKey,
            queryFn: this.track(queryKey, () => read()),
            staleTime: 0,
          }),
        signal,
      })
    }

    return { ready, readAgain }
  }

  /**
   * Registers the live channel's check for lost coverage, which `checkCoverage` runs; the returned
   * cleanup removes it. One channel owns a registry's coverage at a time.
   */
  watchCoverage(check: () => void) {
    this.#coverageCheck = check

    return () => {
      if (this.#coverageCheck === check) {
        this.#coverageCheck = undefined
      }
    }
  }

  /**
   * Runs the live channel's coverage check at once, so a dispatch that relies on a read started
   * after the last hint first sees a coverage loss a throttled timer has not yet reported. Call it
   * from event handlers, never during render: a loss stamps every read.
   */
  checkCoverage() {
    this.#coverageCheck?.()
  }

  /**
   * Records a live hint synchronously on receipt, before any reconciliation it causes: each tracked
   * key stamps the orders its relevance names. A command-relevant hint also fences the key's
   * in-flight read, so it can never verify: a read from before the key's previous command stamp is
   * cancelled, keeping the data already adopted, while a replacement started after it runs on as
   * retained data. A boundary (`ready`, a reset or coverage loss) also moves each relevant key's
   * start-order boundary.
   */
  noteHint(
    relevant: (queryKey: QueryKey) => Relevance = EVERY_READ,
    boundary = false,
    cursor?: StreamCursor,
  ) {
    this.#stamp(relevant, boundary, cursor)
    this.#changed()
  }

  /**
   * Registers an awaited reload of the key with its own cutoff (`after`) and its own 10 s bound,
   * which the registry starts and checks. `onExpire` runs if the bound passes first.
   */
  beginWait(queryKey: QueryKey, after: number, onExpire: () => void): ReloadWait {
    const hash = hashKey(queryKey)
    const waiter: Waiter = { after, onExpire }
    const waiters = this.#waiters.get(hash) ?? new Set<Waiter>()
    waiters.add(waiter)
    this.#waiters.set(hash, waiters)
    return {
      release: () => {
        clearTimeout(waiter.timer)
        waiters.delete(waiter)
        if (waiters.size === 0 && this.#waiters.get(hash) === waiters) {
          this.#waiters.delete(hash)
        }
      },
      // The bound is the due time, not the timer: a late callback can't let a result through.
      expired: () => waiter.dueAt !== undefined && performance.now() >= waiter.dueAt,
      joined: () => {
        waiter.reading = true
        const entry = this.#entries.get(hash)
        const running = entry?.newest
        const fetching = this.#client.getQueryState(queryKey)?.fetchStatus === 'fetching'
        if (running && fetching && (running.overtaken || running.startOrder <= after)) {
          this.#armWaiter(waiter)
        }
      },
      // Every path to an unqualified result has armed the bound already; this keeps the loop bounded.
      unqualified: () => this.#armWaiter(waiter),
    }
  }

  /** Starts a reload's bound, once; nothing extends it. */
  #armWaiter(waiter: Waiter) {
    if (waiter.dueAt !== undefined) {
      return
    }
    waiter.dueAt = performance.now() + REPLACED_READ_WAIT_MS
    waiter.timer = setTimeout(waiter.onExpire, REPLACED_READ_WAIT_MS)
  }

  /**
   * A hint overtook or cancelled the key's reads: the mounted gate's deadline starts, if the key
   * is shown, its cutoff unmet and none runs, and so does every waiting reload's.
   */
  #armDeadlines(entry: KeyEntry) {
    for (const waiter of this.#waiters.get(hashKey(entry.queryKey)) ?? []) {
      this.#armWaiter(waiter)
    }
    if (entry.overdue !== undefined || !this.#shown(entry) || this.#commandMet(entry)) {
      return
    }
    entry.overdueAt = performance.now() + REPLACED_READ_WAIT_MS
    entry.overdue = setTimeout(() => this.#expire(entry.queryKey), REPLACED_READ_WAIT_MS)
  }

  #clearOverdue(entry: KeyEntry) {
    clearTimeout(entry.overdue)
    entry.overdue = undefined
    entry.overdueAt = undefined
  }

  /** The key's deadline has passed but its timer, throttled in a background tab, hasn't run. */
  #pastDue(entry: KeyEntry | undefined) {
    return (
      entry?.overdueAt !== undefined &&
      performance.now() >= entry.overdueAt &&
      this.#shown(entry) &&
      !this.#commandMet(entry)
    )
  }

  #shown(entry: KeyEntry) {
    return this.#client.getQueryCache().get(hashKey(entry.queryKey))?.isActive() === true
  }

  /**
   * The mounted gate's rule, by start order alone: cursor coverage makes a read current for
   * display, never for commands.
   */
  #commandMet(entry: KeyEntry) {
    const adopted = entry.adopted
    return (
      adopted !== undefined &&
      adopted.startOrder > entry.commandStamp &&
      adopted.startOrder > entry.startBoundary
    )
  }

  /** No read met the key's command cutoff in time: a shown key reads unavailable until one does. */
  #expire(queryKey: QueryKey) {
    const entry = this.#entries.get(hashKey(queryKey))
    if (!entry) {
      return
    }
    this.#clearOverdue(entry)
    if (!this.#shown(entry) || this.#commandMet(entry)) {
      return
    }
    entry.overdueExpired = true
    this.#clear(entry)
    this.#changed()
  }

  /** Records that the live channel stopped covering the scope: a boundary for every read. */
  noteCoverageLost() {
    this.#lastLoss = this.#stamp(EVERY_READ, true)
    this.#changed()
  }

  #stamp(relevant: (queryKey: QueryKey) => Relevance, boundary: boolean, cursor?: StreamCursor) {
    const order = this.nextOrder()
    for (const entry of this.#entries.values()) {
      const relevance = relevant(entry.queryKey)
      if (relevance.display || relevance.command) {
        entry.hints.push({
          order,
          display: relevance.display,
          command: relevance.command,
          cursor: boundary ? undefined : cursor,
        })
        if (entry.hints.length > MAX_STAMPED_HINTS) {
          const dropped = entry.hints.splice(0, entry.hints.length - MAX_STAMPED_HINTS)
          entry.hintsLostAt = dropped.at(-1)!.order
        }
      }
      if (relevance.unclassified) {
        entry.verifiedRead = undefined
        entry.verifiedData = undefined
      }
      if (relevance.display) {
        entry.displayStamp = order
      }
      if (relevance.command) {
        this.#fence(entry)
        entry.commandStamp = order
        // An evicted query has no read to keep: its next mount's first read replaces nothing.
        if (this.#client.getQueryCache().get(hashKey(entry.queryKey))) {
          entry.firstCommandStamp ||= order
        }
        this.#armDeadlines(entry)
        if (boundary) {
          entry.startBoundary = order
        }
      }
    }
    return order
  }

  /**
   * Whether the key's adopted read started after the last loss of live coverage (true if none),
   * so a display that relies on hints to stay current can tell when it no longer can.
   */
  adoptedAfterLoss(queryKey: QueryKey) {
    const adopted = this.#entries.get(hashKey(queryKey))?.adopted
    return this.#lastLoss === 0 || (adopted !== undefined && adopted.startOrder > this.#lastLoss)
  }

  /**
   * Cancels matching in-flight requests so they can never verify, keeping the result already
   * adopted: a reverting or silent cancel leaves that same data in the cache.
   */
  async cancel(filters: QueryFilters, options: { silent?: boolean; revert?: boolean } = {}) {
    const entries: KeyEntry[] = []
    for (const query of this.#client.getQueryCache().findAll(filters)) {
      const entry = this.#entries.get(query.queryHash)
      if (entry?.newest && query.state.fetchStatus !== 'idle') {
        this.#armDeadlines(entry)
        entry.cancelled.add(entry.newest.generation)
        entry.newest.settled = true
        entry.produced = undefined
        entry.expectRevert = true
        entries.push(entry)
      }
    }
    // A reverting cancel restores state synchronously, inside this call.
    const cancelled = this.#client.cancelQueries(filters, options)
    for (const entry of entries) {
      entry.expectRevert = false
    }
    await cancelled
  }

  /** Fences a key's in-flight read against a command-relevant hint about to be stamped. */
  #fence(entry: KeyEntry) {
    const running = entry.newest
    const fetching = this.#client.getQueryState(entry.queryKey)?.fetchStatus !== 'idle'
    if (!running || !fetching || entry.adopted === running) {
      return
    }
    // A read started after any earlier command stamp is a post-hint replacement and is kept, even
    // under a continuous stream; a read from before the key's first stamp is cancelled.
    const replacement = entry.firstCommandStamp > 0 && running.startOrder > entry.firstCommandStamp
    running.overtaken = true
    if (!replacement) {
      // Reverting and silent, so an awaited reload rejects and waits for the replacement.
      void this.cancel({ queryKey: entry.queryKey, exact: true }, { revert: true, silent: true })
    }
  }

  #entry(hash: string, queryKey: QueryKey) {
    let entry = this.#entries.get(hash)
    if (!entry) {
      entry = {
        queryKey,
        commandStamp: 0,
        displayStamp: 0,
        startBoundary: 0,
        firstCommandStamp: 0,
        hints: [],
        generations: 0,
        cancelled: new Set(),
        observers: new Map(),
        followUpScheduled: false,
      }
      this.#entries.set(hash, entry)
    }
    return entry
  }

  #begin(hash: string, queryKey: QueryKey): Request {
    const entry = this.#entry(hash, queryKey)
    if (entry.newest && !entry.newest.settled) {
      // TanStack replaces a running read without a cancel the registry sees.
      for (const waiter of this.#waiters.get(hash) ?? []) {
        if (waiter.reading) {
          this.#armWaiter(waiter)
        }
      }
    }
    entry.generations += 1
    entry.newest = { generation: entry.generations, startOrder: this.nextOrder() }
    entry.produced = undefined
    return entry.newest
  }

  #produced(hash: string, generation: number) {
    const entry = this.#entries.get(hash)
    if (entry?.newest?.generation === generation && !entry.cancelled.has(generation)) {
      entry.produced = generation
    }
  }

  #onCacheEvent(event: QueryCacheNotifyEvent) {
    const hash = event.query.queryHash
    if (event.type === 'removed') {
      const entry = this.#entries.get(hash)
      if (entry) {
        this.#clearOverdue(entry)
        // Only mounted observers outlive their query; its requests can no longer publish.
        this.#entries.set(hash, {
          queryKey: entry.queryKey,
          commandStamp: entry.commandStamp,
          displayStamp: entry.displayStamp,
          startBoundary: entry.startBoundary,
          // A remounted query's first read replaces nothing, so the next hint fences it again.
          firstCommandStamp: 0,
          hints: entry.hints,
          hintsLostAt: entry.hintsLostAt,
          generations: entry.generations,
          cancelled: new Set(),
          failedAt: entry.failedAt,
          // The order outlives the query; its payload doesn't, and no waiter outlives the removal.
          lastRead: entry.lastRead,
          observers: entry.observers,
          followUpScheduled: false,
        })
        this.#changed()
      }
      return
    }
    if (event.type !== 'updated') {
      return
    }
    const entry = this.#entries.get(hash)
    if (!entry) {
      return
    }
    const action = event.action
    switch (action.type) {
      case 'success':
        this.#settleSuccess(entry, hash, action.manual === true, event.query.state)
        return
      case 'error':
      case 'pause':
        if (action.type === 'error' && entry.newest) {
          entry.newest.settled = true
        }
        // A cancel is replaced, not failed.
        if (action.type === 'pause' || !isCancelledError(action.error)) {
          entry.failedAt = this.nextOrder()
          entry.failedStart = entry.newest?.startOrder
        }
        this.#clear(entry)
        return
      case 'setState':
        // Only `cancel`'s own revert, restoring the adopted data, keeps the proof; any other state
        // change, even of equal data or the fetch status, replaces it.
        if (
          !entry.expectRevert ||
          event.query.state.data !== entry.adoptedData ||
          event.query.state.status !== 'success'
        ) {
          this.#clear(entry)
        }
        return
      case 'fetch':
      case 'failed':
      case 'continue':
      case 'invalidate':
        return
    }
  }

  #settleSuccess(
    entry: KeyEntry,
    hash: string,
    manual: boolean,
    state: { data: unknown; dataUpdateCount: number },
  ) {
    if (manual) {
      // A cache write between a request's return and its adoption keeps that request pending.
      entry.manualUpdate = state.dataUpdateCount
      if (entry.merging && entry.adopted !== undefined) {
        if (entry.adopted === entry.verifiedRead) {
          entry.verifiedData = state.data
        }
        entry.adoptedData = state.data
        this.#changed()
        return
      }
      this.#clear(entry)
      return
    }
    const produced = entry.produced
    entry.produced = undefined
    if (entry.newest) {
      entry.newest.settled = true
    }
    // A write made while this result was being published (an observer writing in its callback)
    // is newer than the result, so the cache no longer holds what the request read.
    if (entry.manualUpdate === state.dataUpdateCount) {
      this.#clear(entry)
      return
    }
    // Only the newest request's own result is adopted; a manual write or any other success is not.
    const adoptable =
      produced !== undefined &&
      entry.newest?.generation === produced &&
      !entry.cancelled.has(produced)
    if (!adoptable) {
      this.#clear(entry)
      return
    }
    entry.adopted = entry.newest
    // Hints before this read started are behind it whatever its cursor says.
    entry.hints = entry.hints.filter((hint) => hint.order > (entry.newest?.startOrder ?? 0))
    if (!entry.newest?.overtaken) {
      entry.verifiedRead = entry.newest
      entry.verifiedData = state.data
    }
    entry.adoptedData = state.data
    entry.lastRead = entry.newest?.startOrder
    entry.lastReadData = state.data
    if (this.#commandMet(entry)) {
      entry.overdueExpired = false
      this.#clearOverdue(entry)
    }
    // Only the newest request can publish, so older cancelled markers are no longer needed.
    entry.cancelled.clear()
    this.#changed()
    this.#followUpJoinedObservers(entry, hash)
  }

  #clear(entry: KeyEntry) {
    entry.adoptedData = undefined
    if (entry.adopted !== undefined || entry.verifiedRead !== undefined) {
      entry.adopted = undefined
      entry.verifiedRead = undefined
      entry.verifiedData = undefined
      this.#changed()
    }
  }

  /**
   * An observer that mounted while a request was already running joined it, so that result can't
   * verify it. One more fetch per key follows, so it gets a read of its own even with polling off.
   */
  #followUpJoinedObservers(entry: KeyEntry, hash: string) {
    const newestMount = Math.max(0, ...entry.observers.values())
    if (entry.followUpScheduled || !entry.adopted || entry.adopted.startOrder > newestMount) {
      return
    }
    entry.followUpScheduled = true
    // Outside the cache notification that adopted the result.
    queueMicrotask(() => {
      entry.followUpScheduled = false
      const query = this.#client.getQueryCache().get(hash)
      const stillNeeded =
        query !== undefined &&
        entry.newest !== undefined &&
        entry.newest.startOrder < Math.max(0, ...entry.observers.values())
      if (stillNeeded) {
        void this.#client.refetchQueries({ queryKey: query.queryKey, exact: true, type: 'active' })
      }
    })
  }

  #changed() {
    this.#version += 1
    for (const listener of this.#listeners) {
      listener()
    }
  }
}

/** A held command's wait for a read started after it was asked for. */
export interface ReadRequest {
  ready: () => boolean
  /**
   * Reads the key (joining a read already running), waiting through a cancel for the read that
   * replaced it; rejects with `ReadUnavailable` or the read's own error when it fails, and with
   * `ReadAbandoned` once `signal` aborts.
   */
  readAgain: (signal: AbortSignal) => Promise<void>
}

const registries = new WeakMap<QueryClient, FreshReadRegistry>()

/** The fresh-read registry of a query client, created on first use. */
export function freshReads(client: QueryClient) {
  let registry = registries.get(client)
  if (!registry) {
    registry = new FreshReadRegistry(client)
    registries.set(client, registry)
  }
  return registry
}

/**
 * Awaits a read of a key, waiting through a live update's cancel for the read that replaced it
 * (`awaitReadReplacingCancels`). It resolves only on a tracked read the cache adopted that
 * started after `after` (when given) and after the key's latest command-relevant hint, reading
 * again until one lands. Its bound (`REPLACED_READ_WAIT_MS`) is its own, owned by the registry:
 * it starts when a hint overtakes or cancels the key's read, or the read it joins or gets back
 * can't qualify. Its expiry fails this reload alone; whether the key reads unavailable is the
 * mounted gate's own deadline. An untracked key resolves on its read.
 */
export async function readReplacingCancels<T>(
  options: ReplacedReadOptions<T> & { after?: number },
) {
  const { after, ...replaced } = options
  const registry = freshReads(options.client)

  // The registry owns this reload's bound; it fails once that passes, whatever the timer's timing.
  let expire: (error: ReadUnavailable) => void = () => undefined

  const expired = new Promise<never>((_, reject) => {
    expire = reject
  })
  expired.catch(() => undefined)
  const wait = registry.beginWait(options.queryKey, after ?? 0, () =>
    expire(new ReadUnavailable('timeout')),
  )
  const inner = new AbortController()

  const abandon = () => inner.abort()

  options.signal.addEventListener('abort', abandon)
  try {
    for (;;) {
      if (options.signal.aborted) {
        throw new ReadAbandoned()
      }
      const read = awaitReadReplacingCancels({ ...replaced, signal: inner.signal })
      // A read the bound ends may still settle or fail later; nothing reads it then.
      read.catch(() => undefined)
      wait.joined()
      const data = await Promise.race([read, expired])
      if (!registry.tracked(options.queryKey)) {
        return data
      }
      if (wait.expired()) {
        throw new ReadUnavailable('timeout')
      }
      const qualifying = registry.readSince(options.queryKey, after ?? 0)
      if (qualifying) {
        return qualifying.data as T
      }
      if (options.signal.aborted) {
        throw new ReadAbandoned()
      }
      wait.unqualified()
    }
  } finally {
    wait.release()
    options.signal.removeEventListener('abort', abandon)
    // Ends the inner wait's subscription without cancelling a read others may share.
    inner.abort()
  }
}

/** Cancels reads through the registry, so a cancelled request can never verify a command. */
export function cancelVerified(
  client: QueryClient,
  filters: QueryFilters,
  options?: { silent?: boolean; revert?: boolean },
) {
  return freshReads(client).cancel(filters, options)
}
