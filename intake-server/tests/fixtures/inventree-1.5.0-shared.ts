import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Pool } from 'pg'
import { caseNamed, sequenceNamed } from '../support/inventree-recordings.ts'

// What the InvenTree 1.5.0 fakes share: replies built from the recordings, request parsing, paging
// and the refusal of anything the recordings don't cover.

/**
 * The owned fake's behaviour set. `owned-fake` is the one `/1`–`/3` runs use; `inventree-1.5.0`
 * follows the recorded 1.5.0 server for the endpoints `owned-fake-effects/4` uses, and
 * `inventree-1.5.0-fifth` adds those `/5` uses.
 */
export type FakeBehaviour = 'owned-fake' | 'inventree-1.5.0' | 'inventree-1.5.0-fifth'

/** Whether a behaviour follows the recorded server; `/5`'s includes everything `/4`'s does. */
export function followsInventree(behaviour: FakeBehaviour) {
  return behaviour !== 'owned-fake'
}

export type Json = Record<string, unknown>

/**
 * A recorded reply body from the task 1 fixtures. Replies are built from these rather than
 * retyped, so the fake answers what the server answered.
 */
export function recorded(name: string, step?: number): Json {
  const entry = step === undefined ? caseNamed(name) : sequenceNamed(name).steps[step]!
  return entry.response.body as Json
}

export function recordedRow(name: string): Json {
  return (recorded(name) as unknown as Json[])[0]!
}

export function without(value: Json, keys: string[]): Json {
  const copy = { ...value }
  for (const key of keys) {
    delete copy[key]
  }
  return copy
}

export function reply(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
}

/**
 * A request the recordings don't cover. The fake refuses it with a status InvenTree never sends
 * for these routes, so a test can't come to rely on a guessed answer.
 */
export function unmodelled(response: ServerResponse, reason: string) {
  reply(response, 501, { fake_unmodelled: reason })
}

export function objectBody(bytes: Buffer): Json | null {
  try {
    const value: unknown = JSON.parse(bytes.toString('utf8'))
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Json)
      : null
  } catch {
    return null
  }
}

/** Whether a body holds every required field, and nothing beyond those and the optional ones. */
export function hasFields(body: Json, required: string[], optional: string[] = []) {
  const known = new Set([...required, ...optional])
  return (
    required.every((name) => Object.hasOwn(body, name)) &&
    Object.keys(body).every((name) => known.has(name))
  )
}

/** A related-record PK; DRF's PrimaryKeyRelatedField takes a number or its digits as text. */
export function relatedPk(value: unknown): string | null {
  const text = typeof value === 'number' ? String(value) : value
  return typeof text === 'string' && /^[1-9][0-9]{0,17}$/.test(text) ? text : null
}

/**
 * Text InvenTree stores as sent. Blank or padded text, markup it may strip and control characters
 * other than a line break are unrecorded.
 */
export function plainText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value !== '' &&
    value === value.trim() &&
    !/[<>&]|[^\P{Cc}\n]/u.test(value)
  )
}

/** Length as the server counts it: Python and PostgreSQL count code points, not UTF-16 units. */
export function textLength(value: string) {
  return [...value].length
}

/** A one-line name within the length `docs/InvenTree API.yaml` declares for its field. */
export function plainName(value: unknown, maxLength = 100): value is string {
  return plainText(value) && !value.includes('\n') && textLength(value) <= maxLength
}

/** The recorded reads of a deleted record: DRF's 404 naming the model. */
const NOT_FOUND = {
  StockItem: recorded('stock_read_deleted'),
  Part: recorded('part_read_deleted'),
  Attachment: recorded('attachment_read_deleted'),
  // Not recorded: read from 1.5.0's source. `ParameterDetail` (common/api.py) is the same
  // `RetrieveUpdateDestroyAPI` as `AttachmentDetail`, whose `get_object` names the model.
  Parameter: { detail: 'No Parameter matches the given query.' },
}

/**
 * A detail request for a record that doesn't exist (`stock_read_deleted.json` and its siblings).
 * A `PATCH` looks its record up as a read does (`RetrieveUpdateDestroyAPI`'s `get_object`).
 */
export function notFound(response: ServerResponse, model: keyof typeof NOT_FOUND) {
  reply(response, 404, NOT_FOUND[model])
}

/** Whether `deletePart` deleted this Part; the fakes answer unseeded Parts as existing. */
export async function partDeleted(pool: { query: Pool['query'] }, pk: string) {
  return (await pool.query('SELECT 1 FROM fake_deleted_part WHERE pk = $1', [pk])).rowCount === 1
}

export interface Route {
  method: 'GET' | 'POST' | 'PATCH'
  path: RegExp
}

export function routed(routes: Route[], method: string | undefined, path: string) {
  return routes.some((route) => route.method === method && route.path.test(path))
}

/**
 * A page's links. `manufacturer_part_list_for_part_paged.json` and
 * `supplier_part_list_for_part_paged.json` record `next`: the request's own URL with its
 * parameters sorted by name. `previous`, which drops an offset of 0, follows the same code
 * (`LimitOffsetPagination`, rest_framework/pagination.py; not recorded).
 */
export function pageLinks(
  request: IncomingMessage,
  count: number,
  limit: number,
  offset: number,
): { next: string | null; previous: string | null } {
  const link = (at: number | null) => {
    const url = new URL(request.url ?? '/', `http://${request.headers.host}`)
    url.searchParams.set('limit', String(limit))
    if (at === null) {
      url.searchParams.delete('offset')
    } else {
      url.searchParams.set('offset', String(at))
    }
    url.searchParams.sort()
    return url.toString()
  }
  const back = offset - limit
  return {
    next: offset + limit < count ? link(offset + limit) : null,
    previous: offset > 0 ? link(back > 0 ? back : null) : null,
  }
}
