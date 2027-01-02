import { sha256 } from '#/digest.ts'
import { LOCAL_DESIGNATED_ORIGIN } from '#/inventory/transport.ts'
import { timeoutSignal } from '#/time/clock.ts'

export interface Reply {
  status: number
  /** The parsed reply, or null for one that isn't JSON. */
  body: unknown
  bytes: Buffer
}

/** One account's requests to the local InvenTree. */
export interface InventreeUser {
  get(path: string): Promise<Reply>
  send(method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<Reply>
  /** Attaches a file, as the app does: JSON unless it says otherwise. */
  attach(
    fields: Record<string, string>,
    name: string,
    bytes: Buffer,
    type?: 'application/json' | 'application/zip',
  ): Promise<Reply>
}

export const basic = (user: string, password: string) =>
  `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`

/** A password as it is, and as a request carries it for that user. */
export const passwordForms = (user: string, password: string) => [
  password,
  basic(user, password).slice('Basic '.length),
]

export const token = (value: string) => `Token ${value}`

const REQUEST_MS = 30_000

/**
 * Requests to the local InvenTree and nowhere else: the origin isn't a setting, a path can't name
 * another one, and a redirect isn't followed.
 */
export function inventreeUser(authorization: string, send: typeof fetch = fetch): InventreeUser {
  async function request(method: string, path: string, body?: BodyInit, type?: string) {
    const url = new URL(path, LOCAL_DESIGNATED_ORIGIN)
    if (url.origin !== LOCAL_DESIGNATED_ORIGIN) {
      throw new Error('local_inventree_only')
    }
    const timeout = timeoutSignal(REQUEST_MS)
    try {
      const response = await send(url, {
        method,
        headers: { authorization, ...(type ? { 'content-type': type } : {}) },
        body,
        redirect: 'manual',
        signal: timeout.signal,
      })
      const bytes = Buffer.from(await response.arrayBuffer())
      return { status: response.status, body: parsed(bytes), bytes }
    } finally {
      timeout.cancel()
    }
  }

  return {
    get: (path) => request('GET', path),
    send: (method, path, body) =>
      body === undefined
        ? request(method, path)
        : request(method, path, JSON.stringify(body), 'application/json'),
    attach(fields, name, bytes, type = 'application/json') {
      const form = new FormData()
      for (const [field, value] of Object.entries(fields)) {
        form.set(field, value)
      }
      form.set('attachment', new Blob([new Uint8Array(bytes)], { type }), name)
      return request('POST', '/api/attachment/', form)
    },
  }
}

function parsed(bytes: Buffer): unknown {
  try {
    return JSON.parse(bytes.toString('utf8'))
  } catch {
    return null
  }
}

export const digestOf = (bytes: Buffer) => sha256(bytes).toString('hex')

/** A record's fields, from a reply that must have the status. */
export function record(reply: Reply, status: number, what: string): Record<string, unknown> {
  if (reply.status !== status || !reply.body || typeof reply.body !== 'object') {
    throw new Error(`${what} answered ${reply.status}: ${JSON.stringify(reply.body)}`)
  }
  return reply.body as Record<string, unknown>
}

/** A page's rows, from a reply that must be one. */
export function rows(reply: Reply, what: string): Record<string, unknown>[] {
  const { results } = record(reply, 200, what)
  if (!Array.isArray(results)) {
    throw new Error(`${what} answered no list`)
  }
  return results as Record<string, unknown>[]
}
