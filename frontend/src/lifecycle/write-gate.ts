import { UPDATE_REQUIRED_HEADER } from '@invimport/contracts'

/**
 * Why this page may no longer write: the server speaks a newer live protocol, so this build's
 * requests may no longer mean what the server expects; or it runs without a database.
 */
export type WriteBlock = 'update_required' | 'no_database'

/** The response header a server without a database sends, so this page saves nothing. */
export const NO_DATABASE_HEADER = 'x-intake-history'

/** Thrown, at dispatch, by a mutating request this page may no longer send. */
export class WritesBlocked extends Error {
  constructor(readonly reason: WriteBlock) {
    super(`writes_blocked:${reason}`)
  }
}

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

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

  /** Latches writes off; update-required replaces a no-database latch, and nothing reopens them. */
  const latch = (reason: WriteBlock) => {
    if (blocked === reason || blocked === 'update_required') {
      return
    }
    blocked = reason
    for (const listener of listeners) {
      listener()
    }
  }

  const gatedFetch: typeof fetch = async (input, init) => {
    const request = requestOf(input, init)
    if (blocked !== null && !readsOnly(request.method, request.url, blocked)) {
      throw new WritesBlocked(blocked)
    }

    const response = await transport(input, init)
    // The server refused this build's write contract before changing anything.
    if (response.headers.get(UPDATE_REQUIRED_HEADER) !== null) {
      latch('update_required')
      throw new WritesBlocked('update_required')
    }

    return response
  }

  return {
    blocked: () => blocked,
    latch,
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
