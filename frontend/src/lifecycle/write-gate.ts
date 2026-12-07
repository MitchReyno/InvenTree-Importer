import { HISTORY_HEADER, UPDATE_REQUIRED_HEADER } from '@invimport/contracts'

/**
 * Why this page may no longer write: the server speaks a newer live protocol, so this build's
 * requests may no longer mean what the server expects; or it runs without a database. Until the
 * page adopts a restored history, `history_changed` stops every request, reads included.
 */
export type WriteBlock = 'update_required' | 'no_database' | 'history_changed'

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
  constructor(readonly status: number | null = null) {
    super('history_changed')
  }
}

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])
const INTAKE_API = /^\/api\/v1\//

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

/**
 * The page's write latch. Once latched it stays latched for the page's lifetime, across batch
 * navigation and token rotation, and its `fetch` refuses every mutating request at dispatch:
 * queued saves, retries and the runner's direct calls included.
 */
export function createWriteGate(transport: typeof fetch = (...args) => fetch(...args)) {
  let blocked: WriteBlock | null = null
  const listeners = new Set<() => void>()
  // The database history this page's state was built on, sent with every Intake API request.
  let history: string | undefined
  // Set from the moment another history (or a head moving backwards) is seen until it is adopted.
  let boundary = false
  // Bumped at each boundary; a response to a request sent under an earlier one is never used.
  let generation = 0
  // Bumped at each adoption, so the page's server state remounts even for the same history.
  let epoch = 0

  const notify = () => {
    for (const listener of listeners) {
      listener()
    }
  }

  /** Earlier reads, queued writes and waiters belong to the history before this point. */
  const markBoundary = () => {
    generation += 1
    if (!boundary) {
      boundary = true
      notify()
    }
  }

  /** Records a history a response, bootstrap or `ready` named; another one is a boundary. */
  const observeHistory = (id: string) => {
    if (history === undefined) {
      history = id
      notify()
    } else if (id !== history) {
      markBoundary()
    }
  }

  /** The page starts again on this history: its server state remounts and requests resume. */
  const adoptHistory = (id: string) => {
    history = id
    boundary = false
    epoch += 1
    notify()
  }

  /** Latches writes off; update-required replaces a no-database latch, and nothing reopens them. */
  const latch = (reason: WriteBlock) => {
    if (blocked === reason || blocked === 'update_required') {
      return
    }
    blocked = reason
    notify()
  }

  const gatedFetch: typeof fetch = async (input, init) => {
    const request = requestOf(input, init)
    if (blocked !== null && !readsOnly(request.method, request.url, blocked)) {
      throw new WritesBlocked(blocked)
    }
    if (boundary) {
      throw new HistoryChanged()
    }

    const dispatched = generation
    const intake = request.url.origin === location.origin && INTAKE_API.test(request.url.pathname)
    let response: Response
    if (intake && history !== undefined && input instanceof Request) {
      const stamped = new Request(input, init)
      stamped.headers.set(HISTORY_HEADER, history)
      response = await transport(stamped)
    } else if (intake && history !== undefined) {
      const headers = new Headers(init?.headers)
      headers.set(HISTORY_HEADER, history)
      response = await transport(input, { ...init, headers: Object.fromEntries(headers) })
    } else {
      response = await transport(input, init)
    }
    const named = intake ? response.headers.get(HISTORY_HEADER) : null
    if (named !== null && named !== 'none') {
      observeHistory(named)
    }
    // Sent under an earlier history: neither its body nor its refusal describes this one.
    if (generation !== dispatched) {
      throw new HistoryChanged(response.status)
    }
    // The server refused this build's write contract before changing anything.
    if (response.headers.get(UPDATE_REQUIRED_HEADER) !== null) {
      latch('update_required')
      throw new WritesBlocked('update_required')
    }

    return response
  }

  return {
    blocked: () => blocked ?? (boundary ? 'history_changed' : null),
    latch,
    history: () => history,
    boundary: () => boundary,
    epoch: () => epoch,
    observeHistory,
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
