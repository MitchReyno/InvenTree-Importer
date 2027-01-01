import type { IncomingMessage } from 'node:http'
import {
  modelId,
  objectBody,
  relatedPk,
  type Answer,
  type Json,
  type Turn,
} from './inventree-1.5.0-shared.ts'
import { fifthUpload, imageForm } from './inventree-1.5.0-uploads.ts'

// How the `/5` behaviour decides whether it answers a request at all. A request is admitted only
// when one row of the table (`FRONT_DOOR`, inventree-1.5.0-fifth-fake.ts) describes all of it.

type Check = (value: string) => boolean
type Checks = Record<string, Check>

/** Every parameter a request may have. It needs each in `must`, and one of `some` if given. */
export interface QueryRule {
  must?: Checks
  may?: Checks
  some?: string[]
  /** A filter whose name holds a PK, which the query must have once. */
  keyed?: { name: RegExp; value: Check }
}

export interface FrontDoorRow {
  method: 'GET' | 'POST' | 'PATCH'
  path: RegExp
  /** The body and its content type; without one, a body is refused. */
  media?: 'json' | 'image' | 'json or image' | 'attachment' | 'any'
  /** The queries it takes; without any, a query is refused. */
  query?: QueryRule[]
  /** Answers the request; without it, the behaviour `/4` has does. */
  answer?: (turn: Turn) => Promise<Answer>
  /** Where the request comes from: the app's code, the design or a recording. */
  from: string
}

/** The PKs a path may name, which the database can hold. */
export const PK = '([1-9][0-9]{0,17})'

export const is =
  (expected: string): Check =>
  (value) =>
    value === expected
export const text: Check = (value) => value !== '' && !/\p{Cc}/u.test(value)
export const day: Check = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value)
export const id: Check = (value) => relatedPk(value) !== null
export const model: Check = (value) => modelId(value) !== null

/** The pages the app asks for (`LIST_MAX_PAGE_SIZE` and `LIST_MAX_OFFSET`, src/inventory/transport.ts). */
const limit: Check = (value) => /^([1-9][0-9]?|100)$/.test(value)
const offset: Check = (value) => /^(0|[1-9][0-9]{0,3}|10000)$/.test(value)

/** A paged list's query: `must` and `may`, with the limit every list has and an offset. */
export function paged(must: Checks, may: Checks = {}): QueryRule {
  return { must: { ...must, limit }, may: { ...may, offset } }
}

/** The query of a paged list that also needs at least one of its filters. */
export function filtered(must: Checks, filters: Checks): QueryRule {
  return { ...paged(must, filters), some: Object.keys(filters) }
}

/** Whether a query is one the rule describes. */
export function queryTaken(
  { must = {}, may = {}, some, keyed }: QueryRule,
  query: URLSearchParams,
) {
  const every = [...query.keys()]
  const isKeyed = (name: string) => keyed?.name.test(name) === true && keyed.value(query.get(name)!)
  const names = every.filter((name) => !isKeyed(name))
  const known: Checks = { ...must, ...may }
  return (
    new Set(names).size === names.length &&
    every.length - names.length === (keyed ? 1 : 0) &&
    names.every((name) => Object.hasOwn(known, name) && known[name]!(query.get(name)!)) &&
    Object.keys(must).every((name) => query.has(name)) &&
    (!some || some.some((name) => query.has(name)))
  )
}

type Content = Pick<Turn, 'body' | 'image'>

/** The request's body as its row describes it, or null when it is anything else. */
function content(media: FrontDoorRow['media'], bytes: Buffer, contentType: string): Content | null {
  const nothing: Content = { body: {}, image: null }
  const json = (): Content | null => {
    const body: Json | null = contentType === 'application/json' ? objectBody(bytes) : null
    return body && { body, image: null }
  }
  if (media === undefined) {
    return bytes.length === 0 ? nothing : null
  }
  const readers: Record<typeof media, () => Content | null> = {
    json,
    image: () => imageForm(bytes, contentType),
    'json or image': () => json() ?? imageForm(bytes, contentType),
    attachment: () => (fifthUpload(bytes, contentType) ? nothing : null),
    any: () => nothing,
  }
  return readers[media]()
}

export interface Admitted extends Content {
  row: FrontDoorRow
  query: URLSearchParams
  pk: string
}

/** The row that describes this request, with what it carries, or null to refuse it. */
export function admit(
  rows: FrontDoorRow[],
  request: IncomingMessage,
  bytes: Buffer,
): Admitted | null {
  const { pathname, searchParams } = new URL(request.url ?? '/', 'http://inventree-fake.invalid')
  const row = rows.find((each) => each.method === request.method && each.path.test(pathname))
  const rules = row?.query ?? [{}]
  if (!row || !rules.some((rule) => queryTaken(rule, searchParams))) {
    return null
  }
  const held = content(row.media, bytes, String(request.headers['content-type'] ?? ''))
  const pk = new RegExp(`/${PK}/(?:[a-z]+/)?$`).exec(pathname)?.[1] ?? ''
  return held && { ...held, row, query: searchParams, pk }
}
