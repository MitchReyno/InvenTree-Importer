import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Pool } from 'pg'
import { caseNamed, recordingsOf, sequenceNamed } from '../support/inventree-recordings.ts'

// What the InvenTree fakes share: replies built from the recordings, request parsing, paging
// and the refusal of anything the recordings don't cover.

/**
 * The owned fake's behaviour set. `owned-fake` is the one `/1`–`/3` runs use; `inventree-1.5.0`
 * follows the recorded 1.5.0 server for the endpoints `owned-fake-effects/4` uses, and
 * `inventree-1.5.0-fifth` adds those `/5` uses and answers as the recorded 1.7.8 server.
 */
export type FakeBehaviour = 'owned-fake' | 'inventree-1.5.0' | 'inventree-1.5.0-fifth'

export type Json = Record<string, unknown>
export type Client = { query: Pool['query'] }

/** A reply decided inside a transaction and sent once it has ended. */
export interface Answer {
  status: number
  body: unknown
  /** The kind of write this answers, once stored. Its reply faults (`LOST_REPLIES`) go by this name. */
  stored?: string
}

/** An image upload's file, as the app's framing names it. */
export interface ImageFile {
  extension: 'png' | 'jpg'
  bytes: Buffer
}

/** An admitted `/5` request, answered in one transaction. */
export interface Turn {
  client: Client
  request: IncomingMessage
  query: URLSearchParams
  /** The PK in a detail path, or an empty text. */
  pk: string
  /** The JSON body, or a form's text fields. */
  body: Json
  image: ImageFile | null
  fault: string
  requestId: string
}

/**
 * A recorded reply body from the task 1 fixtures. Replies are built from these rather than
 * retyped, so the fake answers what the server answered.
 */
export function recorded(name: string, step?: number): Json {
  const entry = step === undefined ? caseNamed(name) : sequenceNamed(name).steps[step]!
  return entry.response.body as Json
}

/** The same from the 1.7.8 recordings, which `/5`'s behaviour follows. */
export function recordedIn178(name: string, step?: number): Json {
  const { caseNamed, sequenceNamed } = recordingsOf('1.7.8')
  const entry = step === undefined ? caseNamed(name) : sequenceNamed(name).steps[step]!
  return entry.response.body as Json
}

export function recordedRow(name: string): Json {
  return (recorded(name) as unknown as Json[])[0]!
}

export function without(value: unknown, keys: string[]): Json {
  const copy = { ...(value as Json) }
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
  answer(response, unmodelledAnswer(reason))
}

export function unmodelledAnswer(reason: string): Answer {
  return { status: 501, body: { fake_unmodelled: reason } }
}

export function answer(response: ServerResponse, { status, body }: Answer) {
  reply(response, status, body)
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

/** 1.5.0's API schema: the largest `model_id` of an `Attachment` or `Parameter`. */
const MAX_MODEL_ID = 2147483647

export function modelId(value: unknown): string | null {
  const pk = relatedPk(value)
  return pk !== null && Number(pk) <= MAX_MODEL_ID ? pk : null
}

/**
 * Text InvenTree stores as sent. Blank or padded text, markup it may strip and control characters
 * other than a line break are unrecorded. Half a surrogate pair can't be stored at all.
 */
export function plainText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value !== '' &&
    value === value.trim() &&
    !/[<>&]|\p{Cs}|[^\P{Cc}\n]/u.test(value)
  )
}

/** Length as the server counts it: Python and PostgreSQL count code points, not UTF-16 units. */
export function textLength(value: string) {
  return [...value].length
}

/** A one-line name within the length 1.5.0's API schema declares for its field. */
export function plainName(value: unknown, maxLength = 100): value is string {
  return plainText(value) && !value.includes('\n') && textLength(value) <= maxLength
}

/** A one-line description, which may be empty but, unlike one left out, not null. */
export function optionalText(value: unknown, maxLength: number): value is string {
  return value === '' || plainName(value, maxLength)
}

/** The recorded reads of a deleted record: DRF's 404 naming the model. */
const NOT_FOUND = {
  StockItem: recorded('stock_read_deleted'),
  Part: recorded('part_read_deleted'),
  Attachment: recorded('attachment_read_deleted'),
  Note: recordedIn178('note_read_without_view_role'),
  PurchaseOrder: recordedIn178('sequence_order_deleted', 1),
  // Not recorded: read from 1.7.8's source, whose order lines take the same `get_object`.
  PurchaseOrderLineItem: { detail: 'No PurchaseOrderLineItem matches the given query.' },
  // Not recorded: read from 1.5.0's source. `ParameterDetail` (common/api.py) is the same
  // `RetrieveUpdateDestroyAPI` as `AttachmentDetail`, whose `get_object` names the model.
  Parameter: { detail: 'No Parameter matches the given query.' },
  Company: recorded('company_read_missing'),
  StockLocation: recorded('location_read_missing'),
  // Nor these: each detail view (company/api.py) reads through the same `get_object`.
  ManufacturerPart: { detail: 'No ManufacturerPart matches the given query.' },
  SupplierPart: { detail: 'No SupplierPart matches the given query.' },
  // Nor these (part/api.py and common/api.py).
  PartCategory: { detail: 'No PartCategory matches the given query.' },
  ParameterTemplate: { detail: 'No ParameterTemplate matches the given query.' },
  PartCategoryParameterTemplate: {
    detail: 'No PartCategoryParameterTemplate matches the given query.',
  },
}

/**
 * A detail request for a record that doesn't exist (`stock_read_deleted.json` and its siblings).
 * A `PATCH` looks its record up as a read does (`RetrieveUpdateDestroyAPI`'s `get_object`).
 */
export function notFound(response: ServerResponse, model: keyof typeof NOT_FOUND) {
  answer(response, notFoundAnswer(model))
}

export function notFoundAnswer(model: keyof typeof NOT_FOUND): Answer {
  return { status: 404, body: NOT_FOUND[model] }
}

/** The first PK each generated range gives out. Under `/5` a seed at or past its own is refused. */
export const FIRST_PKS = {
  stock: 7101,
  part: 8101,
  /** Parameters, manufacturer parts and supplier parts. */
  supported: 9101,
  /** Locations, and companies created with a description. */
  record: 12001,
  attachment: 13001,
  /** Categories, templates, links, and companies created without a description. */
  catalogue: 14001,
}

/** A PK some create may still give out, so only a stored row says a record has it. */
export function generated(pk: string, range: keyof typeof FIRST_PKS) {
  return BigInt(pk) >= BigInt(FIRST_PKS[range])
}

/** Whether `deletePart` deleted this Part; the fakes answer unseeded Parts as existing. */
export async function partDeleted(client: Client, pk: string) {
  return (await client.query('SELECT 1 FROM fake_deleted_part WHERE pk = $1', [pk])).rowCount === 1
}

/** Whether `deleteOwnRecord` deleted this location; unseeded ones answer as existing too. */
export async function locationDeleted(client: Client, pk: string) {
  const found = await client.query('SELECT 1 FROM fake_deleted_location WHERE pk = $1', [pk])
  return found.rowCount === 1
}

/** DRF's refusal of an image it can't open (`ImageField`, rest_framework/fields.py; not recorded). */
export const IMAGE_REFUSED = {
  image: [
    'Upload a valid image. The file you uploaded was either not an image or a corrupted image.',
  ],
}

/**
 * A validation plugin's refusal of a whole record (`run_validation`, InvenTree/serializers.py; read
 * from the source, not recorded).
 */
export const RECORD_REFUSED = { non_field_errors: ['Not allowed'] }

/** DRF's refusal of a related field that names no row (rest_framework/relations.py; not recorded). */
export function missingPk(pk: string) {
  return `Invalid pk "${pk}" - object does not exist.`
}

/**
 * A list filter's refusal of a record that isn't there (`ModelChoiceFilter`; `choiceRefusal` has the
 * source).
 */
export const INVALID_CHOICE =
  'Select a valid choice. That choice is not one of the available choices.'

/** Whether InvenTree has no such Part: it was deleted, or its PK was never given out. */
export async function partMissing(client: Client, pk: string) {
  const made = await client.query('SELECT 1 FROM fake_part WHERE pk = $1', [pk])
  return (generated(pk, 'part') && !made.rowCount) || partDeleted(client, pk)
}

/**
 * A page's links. `manufacturer_part_list_for_part_paged.json` and
 * `supplier_part_list_for_part_paged.json` record `next`: the request's own URL with its
 * parameters sorted by name. `previous`, which drops an offset of 0, follows the same code (not
 * recorded; `LimitOffsetPagination.get_previous_link`, rest_framework/pagination.py in DRF 3.17.1,
 * which 1.5.0's requirements.txt pins).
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
