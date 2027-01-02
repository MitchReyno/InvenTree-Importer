import { HISTORY_HEADER, UPDATE_REQUIRED_HEADER } from '@invimport/contracts'

/**
 * Why this page may no longer write: the server speaks a newer live protocol, so this build's
 * requests may no longer mean what the server expects; or it runs without a database. Until the
 * page adopts a restored history, `history_changed` stops every request, reads included. While the
 * operator has no session or lacks access, `no_access` refuses writes and holds reads until it returns.
 */
export type WriteBlock = 'update_required' | 'no_database' | 'history_changed' | 'no_access'

/** Whether the page must be reloaded for an update, given what blocks it. */
export function requiresUpdate(blocked: WriteBlock | null) {
  return blocked === 'update_required'
}

/** Whether a block stops dismissal without explicit discard because writes can no longer reach the current view. */
export function isBoundaryBlock(reason: WriteBlock | null) {
  return reason === 'history_changed' || reason === 'update_required'
}

/** The response header naming the database history, or `none` for a server without a database. */
export const NO_DATABASE_HEADER = HISTORY_HEADER

/** Thrown, at dispatch, by a mutating request this page may no longer send. */
export class WritesBlocked extends Error {
  constructor(readonly reason: WriteBlock) {
    super(`writes_blocked:${reason}`)
  }
}

/**
 * Thrown in place of a response to a request sent before the page saw another database history.
 * Its outcome on the earlier history is unknown and must never be applied to the new one.
 */
export class HistoryChanged extends WritesBlocked {
  constructor(
    readonly status: number | null = null,
    readonly dispatched = status !== null,
  ) {
    super('history_changed')
  }
}

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])
const INTAKE_API = /^\/api\/v1\//
const HISTORY_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** Statuses whose responses can't carry a body. */
const NULL_BODY_STATUS = new Set([101, 204, 205, 304])

/** Whether a string is a canonical database history UUID. */
export function isValidHistoryUuid(value: unknown): value is string {
  return typeof value === 'string' && HISTORY_UUID.test(value)
}

/**
 * Thrown when an Intake API response carries no history header after the page already observed
 * a history, keeping unmarked rollback or proxy responses out of history-owned views.
 */
export class UnqualifiedHistory extends Error {
  constructor(readonly status: number) {
    super('unqualified_history')
  }
}

/** Whether an error came from the history/write gate and must not be treated as an ordinary failure. */
export function isWriteGateError(error: unknown): error is WritesBlocked | UnqualifiedHistory {
  return error instanceof WritesBlocked || error instanceof UnqualifiedHistory
}

/** The audited POSTs that only read: the Records existing-record lookup. */
const READ_ONLY_POSTS = [/^\/api\/v1\/batches\/[^/]+\/records\/existing\/lookup$/]

/**
 * Whether a request may still be sent once writes are blocked. After update-required the
 * read-only POSTs stop too: the server's CSRF token may have changed, and the latch outlasts any
 * bootstrap refresh, so only a reload reopens them.
 */
export function readsOnly(method: string, url: URL, reason: WriteBlock | null = null) {
  if (READ_METHODS.has(method.toUpperCase())) {
    return true
  }

  return (
    reason !== 'update_required' &&
    method.toUpperCase() === 'POST' &&
    READ_ONLY_POSTS.some((path) => path.test(url.pathname))
  )
}

function requestOf(input: RequestInfo | URL, init: RequestInit | undefined) {
  if (input instanceof Request) {
    return { method: init?.method ?? input.method, url: new URL(input.url) }
  }

  return { method: init?.method ?? 'GET', url: new URL(String(input), location.origin) }
}

/** Whether a request's own deadline ended it, rather than its caller. */
function expired(signal: AbortSignal | null | undefined) {
  return signal?.reason instanceof DOMException && signal.reason.name === 'TimeoutError'
}

/** How long a read that waited for access may take once sent, when its own deadline has passed. */
const LATER_READ_MS = 10_000

/** A read to send after waiting, with a new deadline if its own passed meanwhile. */
function laterRead(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
): [RequestInfo | URL, RequestInit | undefined] {
  const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined)
  return expired(signal)
    ? [input, { ...init, signal: AbortSignal.timeout(LATER_READ_MS) }]
    : [input, init]
}

/** Thrown, before sending, for a request whose target is not this page's intake API. */
export class ForeignTarget extends Error {
  constructor() {
    super('foreign_request_target')
  }
}

/** The request's URL when it is this page's origin under `/api/v1`; anything else is refused. */
function intakeTarget(input: RequestInfo | URL) {
  const url =
    input instanceof Request ? new URL(input.url) : new URL(String(input), location.origin)
  const intake =
    url.origin === location.origin &&
    url.username === '' &&
    url.password === '' &&
    INTAKE_API.test(url.pathname)
  if (!intake) {
    throw new ForeignTarget()
  }
  return url
}

/**
 * The page's only call to `fetch`. It sends to this page's intake API and nowhere else, and
 * never follows a redirect, so no response can come from another target.
 */
export const sendToIntake: typeof fetch = async (input, init) => {
  const url = intakeTarget(input)
  if (input instanceof Request) {
    return fetch(new Request(input, { ...init, redirect: 'error' }))
  }
  return fetch(url.href, { ...init, redirect: 'error' })
}

type ObservedHistory = { kind: 'unobserved' } | { kind: 'none' } | { kind: 'history'; id: string }

/**
 * The page's write latch. Once latched it stays latched for the page's lifetime, across batch
 * navigation and token rotation, and its `fetch` refuses every mutating request at dispatch,
 * queued saves and retries included. It sends only to this page's intake API.
 */
export function createWriteGate(
  transport: typeof fetch = sendToIntake,
  onUnqualified?: () => void,
  /** The server refused a request for access; settles once bootstrap has said what access there is. */
  onRefused?: () => Promise<unknown> | undefined,
) {
  let blocked: WriteBlock | null = null
  let access = true
  let accessLosses = 0

  const updateRequired = () => requiresUpdate(blocked)

  const listeners = new Set<() => void>()
  // Whether this page has observed no history yet, explicit `none` (no DB), or a history UUID.
  let observed: ObservedHistory = { kind: 'unobserved' }
  // The replacement target observed during a pending boundary, or undefined for a same-id head regression.
  let pendingCandidate: { kind: 'history'; id: string } | { kind: 'none' } | undefined
  // Set from the moment another history (or a head moving backwards) is seen until it is adopted.
  let boundary = false
  // Bumped at each boundary or update_required latch so pre-event responses are fenced.
  let generation = 0
  // Bumped only on restore boundaries so bootstrap restarts independently without resetting cold update_required.
  let boundaryGeneration = 0
  // Bumped at each adoption, so the page's server state remounts even for the same history.
  let epoch = 0

  const notify = () => {
    for (const listener of listeners) {
      listener()
    }
  }

  /** Earlier reads, queued writes and waiters belong to the history before this point. */
  const markBoundary = (candidate?: { kind: 'history'; id: string } | { kind: 'none' }) => {
    generation += 1
    boundaryGeneration += 1
    boundary = true
    pendingCandidate = candidate
    notify()
  }

  /** Records a history a response, bootstrap or `ready` named; any change from observed state is a boundary. */
  const observeHistory = (id: string) => {
    if (!boundary) {
      if (observed.kind === 'unobserved') {
        observed = { kind: 'history', id }
        notify()
        return
      }
      if (observed.kind !== 'history' || observed.id !== id) {
        markBoundary({ kind: 'history', id })
      }
      return
    }
    if (pendingCandidate === undefined) {
      if (observed.kind !== 'history' || observed.id !== id) {
        markBoundary({ kind: 'history', id })
      } else {
        pendingCandidate = { kind: 'history', id }
      }
      return
    }
    if (pendingCandidate.kind !== 'history' || pendingCandidate.id !== id) {
      markBoundary({ kind: 'history', id })
    }
  }

  /** Records an explicit no-database header; after a configured history this starts a boundary to none. */
  const observeNoDatabase = () => {
    if (!boundary) {
      if (observed.kind === 'unobserved') {
        observed = { kind: 'none' }
        latch('no_database')
        return
      }
      if (observed.kind === 'history') {
        markBoundary({ kind: 'none' })
      } else {
        latch('no_database')
      }
      return
    }
    if (pendingCandidate?.kind !== 'none') {
      markBoundary({ kind: 'none' })
    }
  }

  /**
   * The page starts again on this history (none from a server without a database, or from an
   * earlier build): its server state remounts and requests resume.
   */
  const adoptHistory = (id: string | undefined) => {
    observed = id === undefined ? { kind: 'none' } : { kind: 'history', id }
    pendingCandidate = undefined
    boundary = false
    epoch += 1
    notify()
  }

  /** Stops every request while the operator has no access, and lets them go again afterwards. */
  const setAccess = (allowed: boolean) => {
    if (access !== allowed) {
      access = allowed
      accessLosses += allowed ? 0 : 1
      notify()
    }
  }

  /** The page dropped its workspace: nothing left from it may send, even once access returns. */
  const startAgain = () => {
    epoch += 1
    notify()
  }

  /** Latches writes off; update-required replaces no-database, invalidates in-flight responses, and stays latched. */
  const latch = (reason: WriteBlock) => {
    if (blocked === reason || blocked === 'update_required') {
      return
    }
    blocked = reason
    if (reason === 'update_required') {
      generation += 1
    }
    notify()
  }

  /**
   * Waits out lost access, so what a read refreshes stays as last seen instead of failing. It also
   * ends when nothing should be read for its owner any more, which the next send finds.
   */
  const untilAccess = (signal: AbortSignal | undefined, owner?: number) =>
    new Promise<void>((resolve, reject) => {
      const stop = () => {
        listeners.delete(settle)
        signal?.removeEventListener('abort', cancel)
      }

      const settle = () => {
        if (access || boundary || (owner !== undefined && owner !== epoch)) {
          stop()
          resolve()
        }
      }

      const cancel = () => {
        // The request's own deadline passing isn't the caller giving up: it hasn't been sent.
        if (!expired(signal)) {
          stop()
          reject(signal!.reason as Error)
        }
      }

      listeners.add(settle)
      signal?.addEventListener('abort', cancel)
      settle()
      if (signal?.aborted) {
        cancel()
      }
    })

  const fenceResponse = (
    target: Response,
    dispatched: number,
    status: number,
    owner?: number,
  ): Response => {
    const check = () => {
      if (generation !== dispatched || (owner !== undefined && owner !== epoch)) {
        throw new HistoryChanged(status)
      }
    }

    const baseClone = target.clone.bind(target)
    const baseJson = target.json.bind(target)
    const baseText = target.text.bind(target)
    const baseBuffer = target.arrayBuffer.bind(target)
    target.clone = () => fenceResponse(baseClone(), dispatched, status, owner)
    target.json = async () => {
      check()
      let decoded: unknown
      try {
        decoded = await baseJson()
      } catch (error) {
        check()
        throw error
      }
      check()
      return decoded
    }
    target.text = async () => {
      check()
      let text: string
      try {
        text = await baseText()
      } catch (error) {
        check()
        throw error
      }
      check()
      return text
    }
    target.arrayBuffer = async () => {
      check()
      let buffer: ArrayBuffer
      try {
        buffer = await baseBuffer()
      } catch (error) {
        check()
        throw error
      }
      check()
      return buffer
    }
    return target
  }

  const sendGated = async (
    input: RequestInfo | URL,
    init?: RequestInit,
    owner?: number,
  ): Promise<Response> => {
    intakeTarget(input)
    if (owner !== undefined && owner !== epoch) {
      throw new HistoryChanged()
    }
    const request = requestOf(input, init)
    if (blocked !== null && !readsOnly(request.method, request.url, blocked)) {
      throw new WritesBlocked(blocked)
    }
    if (boundary) {
      throw new HistoryChanged()
    }
    const read = READ_METHODS.has(request.method.toUpperCase())
    if (!access && !read) {
      throw new WritesBlocked('no_access')
    }
    if (!access) {
      const { signal } = input instanceof Request ? input : { signal: init?.signal ?? undefined }
      await untilAccess(signal, owner)
      return sendGated(...laterRead(input, init), owner)
    }

    const dispatched = generation
    const currentHistory = observed.kind === 'history' ? observed.id : undefined
    let response: Response
    try {
      if (currentHistory !== undefined && input instanceof Request) {
        const stamped = new Request(input, init)
        stamped.headers.set(HISTORY_HEADER, currentHistory)
        response = await transport(stamped)
      } else if (currentHistory !== undefined) {
        const headers = new Headers(init?.headers)
        headers.set(HISTORY_HEADER, currentHistory)
        response = await transport(input, { ...init, headers: Object.fromEntries(headers) })
      } else {
        response = await transport(input, init)
      }
    } catch (error) {
      if (generation !== dispatched || (owner !== undefined && owner !== epoch)) {
        throw new HistoryChanged(null, true)
      }
      throw error
    }
    // Sent under an earlier history: neither its body, its refusal nor its history header
    // describes this one, and a history it names must not start another boundary.
    if (generation !== dispatched || (owner !== undefined && owner !== epoch)) {
      throw new HistoryChanged(response.status)
    }
    const named = response.headers.get(HISTORY_HEADER)
    if (named === 'none') {
      observeNoDatabase()
    } else if (named !== null) {
      if (isValidHistoryUuid(named)) {
        observeHistory(named)
      } else {
        latch('update_required')
        throw new WritesBlocked('update_required')
      }
    }
    if (generation !== dispatched || (owner !== undefined && owner !== epoch)) {
      throw new HistoryChanged(response.status)
    }
    // The server refused this build's write contract before changing anything.
    if (response.headers.get(UPDATE_REQUIRED_HEADER) !== null) {
      latch('update_required')
      throw new WritesBlocked('update_required')
    }
    // Once history is observed, unmarked Intake responses cannot enter history-owned views;
    // ask bootstrap to distinguish a rollback from a transient proxy failure.
    if (observed.kind !== 'unobserved' && named === null) {
      onUnqualified?.()
      if (updateRequired()) {
        throw new WritesBlocked('update_required')
      }
      throw new UnqualifiedHistory(response.status)
    }
    if (response.status === 401 || response.status === 403) {
      const explained = onRefused?.()
      if (read) {
        // Sent again only once access was lost and returned, so a refusal can't repeat by itself.
        await explained?.catch(() => undefined)
        if (!access) {
          return sendGated(...laterRead(input, init), owner)
        }
      }
    }
    // The body is read here, and decoding is fenced, so nothing decoded after a boundary returns.
    let body: ArrayBuffer | null = null
    if (!NULL_BODY_STATUS.has(response.status)) {
      try {
        body = await response.arrayBuffer()
      } catch (error) {
        if (generation !== dispatched || (owner !== undefined && owner !== epoch)) {
          throw new HistoryChanged(response.status, true)
        }
        throw error
      }
    }
    if (generation !== dispatched || (owner !== undefined && owner !== epoch)) {
      throw new HistoryChanged(response.status)
    }

    return fenceResponse(
      new Response(body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      }),
      dispatched,
      response.status,
      owner,
    )
  }

  const gatedFetch: typeof fetch = (input, init) => sendGated(input, init)

  /**
   * A fetch for one server-state mount: once the page adopts another history it refuses to
   * send, so a continuation left from the earlier mount can't write to the new history.
   */
  const bound = (owner = epoch): typeof fetch => {
    return (input, init) => sendGated(input, init, owner)
  }

  return {
    blocked: (): WriteBlock | null => {
      if (blocked === 'update_required') {
        return blocked
      }
      if (boundary) {
        return 'history_changed'
      }
      return access ? blocked : 'no_access'
    },
    updateRequired,
    latch,
    setAccess,
    /**
     * For a command that reads before it writes, called as the operator asks for it. The answer
     * says whether access has held since: if not, the read waited for it, and nothing is sent by
     * itself when it returns.
     */
    watchAccess: () => {
      const [had, losses] = [access, accessLosses]
      return () => had && accessLosses === losses
    },
    startAgain,
    history: () => (observed.kind === 'history' ? observed.id : undefined),
    hasObserved: () => observed.kind !== 'unobserved',
    boundary: () => boundary,
    epoch: () => epoch,
    generation: () => generation,
    boundaryGeneration: () => boundaryGeneration,
    bound,
    observeHistory,
    observeNoDatabase,
    markBoundary,
    adoptHistory,
    subscribe(listener: () => void) {
      listeners.add(listener)

      return () => {
        listeners.delete(listener)
      }
    },
    fetch: gatedFetch,
  }
}

export type WriteGate = ReturnType<typeof createWriteGate>
