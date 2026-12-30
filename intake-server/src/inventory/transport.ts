import { createHash } from 'node:crypto'
import { INVENTREE_UPLOAD_LIMIT_BYTES, MEDIA_SOURCE_MAX_BYTES } from '@invimport/contracts/media'
import { Digest, Id, PositivePk, validParameterFillValue } from '@invimport/contracts'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { Readable } from 'node:stream'
import {
  capabilityAdmits,
  capabilityHeldBy,
  type CapabilityKind,
  type GatedCapability,
} from '#/execution/effects/effects-capability.ts'
import {
  MAX_RECORD_FILE_BYTES,
  RECORD_FILE_MODELS,
  type RecordFileModel,
} from '#/execution/record-files/model.ts'
import { STOCK_DETAIL_FIELDS } from '#/execution/effects/stock-line-details.ts'
import { STOCK_NOTE_TITLE } from './note-html.ts'
import {
  isOrderCreate,
  ORDER_STOCK_FIELDS,
  orderReadPath,
  requireLinkedStock,
  requireOrderCreate,
  requireReceive,
  type OrderCreateKind,
  type OrderRead,
  type ReadChecks,
} from './order-requests.ts'
import { approvedTagNamesValid } from './tags.ts'
import { IntakeError } from '#/errors/intake-error.ts'
import { timeoutSignal } from '#/time/clock.ts'

export class InventoryTransportError extends IntakeError {
  readonly code = 'target_redirect_refused'

  constructor() {
    super('target_redirect_refused')
  }
}

export interface TargetBinding {
  targetId: string
  contextId: string
}
export interface TargetProfile extends TargetBinding {
  kind: 'protected-read-only' | 'owned-disposable' | 'designated-inventree'
  origin: string
  /**
   * A designated profile's origin as its deployment's designation records it. Only the runner sets
   * it, after checking the designation; without it a designated profile cannot write.
   */
  designatedOrigin?: string
  protectedOrigins: readonly string[]
  credential: string
  attachmentCapability?: 'owned-fake-media/1'
  effectsCapability?: Exclude<GatedCapability, 'owned-fake-media/1'>
}

/** The local development InvenTree, the one plain-HTTP origin a designation may name. */
export const LOCAL_DESIGNATED_ORIGIN = 'http://127.0.0.1:4320'

/** The HTTPS origins migration 0069's origin trigger admits: DNS-style lower-case host, optional port. */
const DESIGNATED_HTTPS_ORIGIN =
  /^https:\/\/[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:[1-9][0-9]{0,4})?$/

/** A designated origin is the local development InvenTree or an HTTPS origin, spelled canonically. */
export function isDesignatedOrigin(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false
  }
  if (value === LOCAL_DESIGNATED_ORIGIN) {
    return true
  }
  if (!URL.canParse(value)) {
    return false
  }
  const url = new URL(value)
  return url.origin === value && DESIGNATED_HTTPS_ORIGIN.test(value)
}

export type ReadOperation = {
  kind:
    | 'get_part'
    | 'get_tagged_part'
    | 'get_location'
    | 'get_stock'
    | 'get_category'
    | 'get_parameter_template'
    | 'get_category_parameter'
    | 'get_company'
  pk: string
}
/**
 * Bounded catalogue list reads. InvenTree's LimitOffsetPagination has no default page size, so an
 * omitted limit would return the entire catalogue; every list request therefore carries one.
 */
export type ListOperation = {
  kind: 'list_locations' | 'list_supplier_companies' | 'list_categories'
  limit: number
  offset: number
  search?: string
}
export const LIST_MAX_PAGE_SIZE = 100
export const LIST_MAX_OFFSET = 10000
export const LIST_SEARCH_MAX_CHARACTERS = 100
export const LIST_MAX_TIMEOUT_MS = 5000
export const CONNECTION_PROBE_TIMEOUT_MS = 10_000
const LIST_PATHS = {
  list_locations: { path: '/api/stock/location/', filters: [] },
  list_supplier_companies: { path: '/api/company/', filters: [['is_supplier', 'true']] },
  // With no parent filter InvenTree lists its whole tree (`CategoryFilter`, part/api.py).
  list_categories: { path: '/api/part/category/', filters: [] },
} as const

function listPath(operation: ListOperation) {
  const validPage =
    Number.isSafeInteger(operation.limit) &&
    operation.limit >= 1 &&
    operation.limit <= LIST_MAX_PAGE_SIZE &&
    Number.isSafeInteger(operation.offset) &&
    operation.offset >= 0 &&
    operation.offset <= LIST_MAX_OFFSET
  const search = operation.search
  const validSearch =
    search === undefined ||
    (typeof search === 'string' &&
      search.length >= 1 &&
      [...search].length <= LIST_SEARCH_MAX_CHARACTERS &&
      !/[\x00-\x1f\x7f]/.test(search))
  if (!operation || !Object.hasOwn(LIST_PATHS, operation.kind) || !validPage || !validSearch) {
    throw new Error('list_operation_refused')
  }
  const target = LIST_PATHS[operation.kind]
  const query = new URLSearchParams()
  for (const [name, value] of target.filters) {
    query.set(name, value)
  }
  query.set('limit', String(operation.limit))
  query.set('offset', String(operation.offset))
  query.set('ordering', 'name')
  if (search !== undefined) {
    query.set('search', search)
  }
  return `${target.path}?${query.toString()}`
}

/** The page size of a Part's newest stock, small because each row carries the item's notes. */
export const NEWEST_STOCK_PAGE = 25

/**
 * One Part's own stock created after a day began, newest first. InvenTree 1.5.0 orders by
 * `creation_date` (stock/api.py:1344) and adds the stock of the Part's variants unless told not to
 * (stock/api.py:631-660). The day also leaves out items with no creation date, which PostgreSQL
 * would list before every other.
 */
function newestStockPath({ part, createdAfter, offset }: NewestStockRead) {
  const dayGiven = /^\d{4}-\d{2}-\d{2}$/.test(createdAfter)
  if (!isPk(part) || !dayGiven || !validPage({ limit: NEWEST_STOCK_PAGE, offset })) {
    throw new Error('list_operation_refused')
  }
  const query = new URLSearchParams({
    part,
    include_variants: 'false',
    created_after: createdAfter,
    ordering: '-creation_date',
    limit: String(NEWEST_STOCK_PAGE),
    offset: String(offset),
  })
  return `/api/stock/?${query.toString()}`
}

interface NewestStockRead {
  part: string
  /** `YYYY-MM-DD`, whose midnight is the server's own (`InvenTreeDateFilter`). */
  createdAfter: string
  offset: number
}

/**
 * A record's attachments, newest first. InvenTree filters by model and orders by the day of upload
 * (1.7.8's API schema, and common/api.py:754-807 in 1.5.0), so a file sent today is among the first
 * unless a hundred others were too.
 */
export function newestAttachmentsPath(model: RecordFileModel, pk: string) {
  if (!RECORD_FILE_MODELS.includes(model) || !isPk(pk)) {
    throw new Error('list_operation_refused')
  }
  const query = new URLSearchParams({
    model_type: model,
    model_id: pk,
    ordering: '-upload_date',
    limit: String(LIST_MAX_PAGE_SIZE),
    offset: '0',
  })
  return `/api/attachment/?${query.toString()}`
}

interface MatchPage {
  limit: number
  offset: number
}

/**
 * Match's bounded list reads. Each kind has a fixed path, fixed parameters and only the filters
 * named here, checked against the pinned InvenTree 1.5.0 / API 530 schema.
 */
export type MatchListOperation =
  | ({ kind: 'search_parts'; search: string } & MatchPage)
  | ({
      kind: 'list_manufacturer_parts'
      mpn?: string
      /** InvenTree's text search, which matches an MPN in any case. */
      search?: string
      manufacturer?: string
      part?: string
    } & MatchPage)
  | ({ kind: 'list_supplier_parts'; sku?: string; supplier?: string; part?: string } & MatchPage)
  | ({ kind: 'list_stock'; part?: string; batch?: string; nsn_tag?: string } & MatchPage)
  | ({ kind: 'list_part_parameters'; part: string } & MatchPage)
  | ({ kind: 'list_part_attachments'; part: string } & MatchPage)
  | ({ kind: 'list_manufacturer_part_attachments'; manufacturer_part: string } & MatchPage)
  | { kind: 'list_category_parameters'; category: string }
  /** The categories directly under one parent, and those at the top level. */
  | ({ kind: 'list_child_categories'; parent: string; name?: string; search?: string } & MatchPage)
  | ({ kind: 'list_top_categories'; name?: string; search?: string } & MatchPage)
  /** InvenTree's text search, which finds a template's name in any case. */
  | ({ kind: 'search_parameter_templates'; search: string } & MatchPage)
  /** Companies whatever their roles, since a name and email are unique across them. */
  | ({ kind: 'list_companies'; name?: string; search?: string } & MatchPage)
  /** The entries in use of the selection list a template takes its values from. */
  | ({ kind: 'list_selection_entries'; selection_list: string; value?: string } & MatchPage)
  /** A template's values on any record, found by InvenTree's text search. */
  | ({ kind: 'search_template_values'; template: string; search?: string } & MatchPage)
  /** The Parts whose value for a template equals this one, as InvenTree converts and compares it. */
  | ({ kind: 'list_parts_by_value'; template: string; value: string } & MatchPage)
  /** The tags on any record, by name, or those whose names hold a search. */
  | ({ kind: 'list_tags'; search?: string } & MatchPage)
export type MatchListKind = MatchListOperation['kind']
/**
 * The pinned API offers no ordering for category mappings, so they are read in one response of
 * at most this many rows and sorted by the caller; a larger set is never merged from pages.
 */
export const CATEGORY_PARAMETERS_MAX = 100
/** The importer's canonical NSN stock tag. */
export const NSN_TAG_PATTERN = /^nsn:[0-9]{4}-[0-9]{2}-[0-9]{3}-[0-9]{4}$/
const MAX_PK = 9223372036854775807n

type MatchValue = 'pk' | 'text' | 'nsn_tag' | 'parameter_value'
type MatchQueryEntry =
  | { fixed: string; value: string }
  | { param: string; property: string; value: MatchValue; required: boolean }

interface MatchListShape {
  path: string
  /** The property whose PK stands for `:pk` in the path and in the parameters' names. */
  keyed?: string
  /** Paged kinds take the caller's limit and offset; the others send one fixed bound. */
  paged: boolean
  /** At least one optional filter must be present, so no kind can list a whole table. */
  needsFilter: boolean
  query: readonly MatchQueryEntry[]
}

function fixed(name: string, value: string): MatchQueryEntry {
  return { fixed: name, value }
}

function filter(
  property: string,
  param: string,
  value: MatchValue,
  required = false,
): MatchQueryEntry {
  return { param, property, value, required }
}

const MATCH_LISTS: Record<MatchListKind, MatchListShape> = {
  search_parts: {
    path: '/api/part/',
    paged: true,
    needsFilter: false,
    query: [fixed('ordering', 'name'), filter('search', 'search', 'text', true)],
  },
  list_manufacturer_parts: {
    path: '/api/company/part/manufacturer/',
    paged: true,
    needsFilter: true,
    query: [
      fixed('manufacturer_detail', 'true'),
      fixed('part_detail', 'true'),
      fixed('ordering', 'MPN'),
      filter('mpn', 'MPN', 'text'),
      filter('search', 'search', 'text'),
      filter('manufacturer', 'manufacturer', 'pk'),
      filter('part', 'part', 'pk'),
    ],
  },
  list_supplier_parts: {
    path: '/api/company/part/',
    paged: true,
    needsFilter: true,
    query: [
      fixed('supplier_detail', 'true'),
      fixed('part_detail', 'true'),
      fixed('ordering', 'SKU'),
      filter('sku', 'SKU', 'text'),
      filter('supplier', 'supplier', 'pk'),
      filter('part', 'part', 'pk'),
    ],
  },
  list_stock: {
    path: '/api/stock/',
    paged: true,
    needsFilter: true,
    // Without include_variants=false a Part filter also returns its variants' stock.
    query: [
      fixed('include_variants', 'false'),
      fixed('part_detail', 'true'),
      fixed('ordering', 'part'),
      filter('part', 'part', 'pk'),
      filter('batch', 'batch', 'text'),
      filter('nsn_tag', 'tags__name', 'nsn_tag'),
    ],
  },
  list_part_parameters: {
    path: '/api/parameter/',
    paged: true,
    needsFilter: false,
    query: [
      fixed('model_type', 'part'),
      filter('part', 'model_id', 'pk', true),
      fixed('ordering', 'template'),
    ],
  },
  list_part_attachments: {
    path: '/api/attachment/',
    paged: true,
    needsFilter: false,
    query: [
      fixed('model_type', 'part'),
      filter('part', 'model_id', 'pk', true),
      fixed('ordering', 'upload_date'),
    ],
  },
  list_manufacturer_part_attachments: {
    path: '/api/attachment/',
    paged: true,
    needsFilter: false,
    query: [
      fixed('model_type', 'manufacturerpart'),
      filter('manufacturer_part', 'model_id', 'pk', true),
      fixed('ordering', 'upload_date'),
    ],
  },
  list_category_parameters: {
    path: '/api/part/category/parameters/',
    paged: false,
    needsFilter: false,
    query: [filter('category', 'category', 'pk', true)],
  },
  list_child_categories: {
    path: '/api/part/category/',
    paged: true,
    needsFilter: false,
    query: [
      filter('parent', 'parent', 'pk', true),
      filter('name', 'name', 'text'),
      filter('search', 'search', 'text'),
      fixed('ordering', 'name'),
    ],
  },
  list_top_categories: {
    path: '/api/part/category/',
    paged: true,
    needsFilter: true,
    query: [
      fixed('top_level', 'true'),
      filter('name', 'name', 'text'),
      filter('search', 'search', 'text'),
      fixed('ordering', 'name'),
    ],
  },
  search_parameter_templates: {
    path: '/api/parameter/template/',
    paged: true,
    needsFilter: false,
    query: [filter('search', 'search', 'text', true), fixed('ordering', 'name')],
  },
  list_companies: {
    path: '/api/company/',
    paged: true,
    needsFilter: true,
    query: [
      filter('name', 'name', 'text'),
      filter('search', 'search', 'text'),
      fixed('ordering', 'name'),
    ],
  },
  list_tags: {
    path: '/api/tag/',
    paged: true,
    needsFilter: false,
    query: [filter('search', 'search', 'text'), fixed('ordering', 'name')],
  },
  list_selection_entries: {
    path: '/api/selection/:pk/entry/',
    keyed: 'selection_list',
    paged: true,
    needsFilter: false,
    query: [fixed('active', 'true'), filter('value', 'value', 'parameter_value')],
  },
  search_template_values: {
    path: '/api/parameter/',
    paged: true,
    needsFilter: false,
    query: [
      filter('template', 'template', 'pk', true),
      filter('search', 'search', 'text'),
      fixed('ordering', 'data'),
    ],
  },
  list_parts_by_value: {
    path: '/api/part/',
    keyed: 'template',
    paged: true,
    needsFilter: false,
    query: [filter('value', 'parameter_:pk', 'parameter_value', true), fixed('ordering', 'name')],
  },
}

function isPk(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    new RegExp(PositivePk.pattern!).test(value) &&
    BigInt(value) <= MAX_PK
  )
}

function isSearchText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 1 &&
    [...value].length <= LIST_SEARCH_MAX_CHARACTERS &&
    !/[\x00-\x1f\x7f]/.test(value)
  )
}

function validPage(operation: Record<string, unknown>) {
  const { limit, offset } = operation
  return (
    typeof limit === 'number' &&
    Number.isSafeInteger(limit) &&
    limit >= 1 &&
    limit <= LIST_MAX_PAGE_SIZE &&
    typeof offset === 'number' &&
    Number.isSafeInteger(offset) &&
    offset >= 0 &&
    offset <= LIST_MAX_OFFSET
  )
}

const READ_CHECKS: ReadChecks = { isPk, isSearchText, validPage }

function validMatchValue(kind: MatchValue, value: unknown) {
  if (kind === 'pk') {
    return isPk(value)
  }
  if (kind === 'nsn_tag') {
    return typeof value === 'string' && NSN_TAG_PATTERN.test(value)
  }
  return kind === 'parameter_value' ? validParameterFillValue(value) : isSearchText(value)
}

function refuseMatchList(): never {
  throw new Error('list_operation_refused')
}

/**
 * Validates a Match list read and builds its path, refusing before any request is sent. Exported
 * so a reader can tell its own invalid operation from a target failure.
 */
export function matchListPath(operation: MatchListOperation, timeoutMs = LIST_MAX_TIMEOUT_MS) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > LIST_MAX_TIMEOUT_MS) {
    refuseMatchList()
  }
  if (!operation || typeof operation !== 'object' || Array.isArray(operation)) {
    refuseMatchList()
  }
  const fields = operation as unknown as Record<string, unknown>
  if (typeof fields.kind !== 'string' || !Object.hasOwn(MATCH_LISTS, fields.kind)) {
    refuseMatchList()
  }
  const shape = MATCH_LISTS[fields.kind as MatchListKind]
  const allowed = new Set(['kind'])
  const key = shape.keyed === undefined ? '' : fields[shape.keyed]
  if (shape.keyed !== undefined) {
    allowed.add(shape.keyed)
    if (!isPk(key)) {
      refuseMatchList()
    }
  }

  const named = (text: string) => text.replace(':pk', key as string)

  if (shape.paged) {
    allowed.add('limit')
    allowed.add('offset')
  }
  for (const entry of shape.query) {
    if ('property' in entry) {
      allowed.add(entry.property)
    }
  }
  const unknownProperty = Object.keys(fields).some((name) => !allowed.has(name))
  if (unknownProperty || (shape.paged && !validPage(fields))) {
    refuseMatchList()
  }

  const query = new URLSearchParams()
  let filters = 0
  for (const entry of shape.query) {
    if ('fixed' in entry) {
      query.set(entry.fixed, entry.value)
      continue
    }
    const value = fields[entry.property]
    if (value === undefined && !entry.required) {
      continue
    }
    if (!validMatchValue(entry.value, value)) {
      refuseMatchList()
    }
    query.set(named(entry.param), value as string)
    filters += 1
  }
  if (shape.needsFilter && filters === 0) {
    refuseMatchList()
  }
  query.set('limit', String(shape.paged ? fields.limit : CATEGORY_PARAMETERS_MAX))
  query.set('offset', String(shape.paged ? fields.offset : 0))
  return `${named(shape.path)}?${query.toString()}`
}

const READ_PATHS = {
  get_part: 'part',
  get_tagged_part: 'part',
  get_location: 'stock/location',
  get_stock: 'stock',
  get_category: 'part/category',
  get_parameter_template: 'parameter/template',
  get_category_parameter: 'part/category/parameters',
  get_company: 'company',
} as const

function origin(value: string): URL {
  const url = new URL(value)
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/' ||
    !['http:', 'https:'].includes(url.protocol)
  ) {
    throw new Error('invalid_target_origin')
  }
  return url
}

function host(value: URL): string {
  // WHATWG URL validates/canonicalizes IP literals, including mapped IPv6 to hex.
  // Group loopback conservatively across address families/ports; do not resolve DNS.
  const hostname = value.hostname.replace(/\.$/, '')
  const loopback =
    hostname === 'localhost' ||
    hostname === '[::1]' ||
    /^127\.[0-9]+\.[0-9]+\.[0-9]+$/.test(hostname) ||
    /^\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]$/.test(hostname)
  return loopback ? '127.0.0.1' : hostname
}

// Fetch's HTTP 421 algorithm can replay even a POST with redirect:'manual'.
// Core http.request emits ONE request, without proxy discovery, redirects or retries.
// Keep the fetch-shaped injection seam for controlled tests, not arbitrary writer adapters.
const singleSend: typeof fetch = async (input, init) => {
  if (
    !(input instanceof URL) ||
    !init ||
    !['GET', 'POST', 'PATCH'].includes(init.method ?? '') ||
    (init.body !== undefined && typeof init.body !== 'string' && !(init.body instanceof Uint8Array))
  ) {
    throw new Error('inventory_transport_call_refused')
  }
  return new Promise<Response>((resolve, reject) => {
    const request = (input.protocol === 'https:' ? httpsRequest : httpRequest)(
      input,
      {
        method: init.method,
        headers: Object.fromEntries(new Headers(init.headers)),
        agent: false,
        signal: init.signal ?? undefined,
      },
      (message) => {
        try {
          const status = message.statusCode!
          const contentType = message.headers['content-type']
          if ([204, 205, 304].includes(status)) {
            message.resume()
          }
          resolve(
            new Response(
              [204, 205, 304].includes(status)
                ? null
                : (Readable.toWeb(message) as ReadableStream<Uint8Array>),
              {
                status,
                headers:
                  typeof contentType === 'string' ? { 'content-type': contentType } : undefined,
              },
            ),
          )
        } catch (error) {
          message.destroy()
          reject(error)
        }
      },
    )
    request.on('error', reject)
    request.end(init.body)
  })
}

export interface TransportOptions {
  /** Supplies the token per request when it can change at runtime; defaults to the profile's. */
  credential?: () => string
  /** Ends any response that echoes the request's token, for reads whose results reach a browser. */
  refuseEcho?: boolean
}

export class TokenEchoError extends IntakeError {
  readonly code = 'target_echoed_token'

  constructor() {
    super('target_echoed_token')
  }
}

/** Stateful chunk scanner that reports whether a stream echoes the request's token. */
function tokenEchoScanner(token: string) {
  const forms = [...new Set([token, JSON.stringify(token).slice(1, -1)])].map((form) =>
    Buffer.from(form, 'utf8'),
  )
  const overlap = Math.max(...forms.map((form) => form.length)) - 1
  let tail = Buffer.alloc(0)
  return (chunk: Uint8Array): boolean => {
    // The previous chunk's end is kept, so a token split across chunks is still found.
    const joined = Buffer.concat([tail, chunk])
    if (forms.some((form) => joined.includes(form))) {
      return true
    }
    tail = joined.subarray(Math.max(0, joined.length - overlap))
    return false
  }
}

/**
 * Ends a response body with an error if it contains the token the request sent, raw or as a
 * JSON string, so nothing read from the target can carry the token on to a caller.
 */
export function withoutEcho(response: Response, token: string): Response {
  if (!response.body || token === '') {
    return response
  }
  const hasEcho = tokenEchoScanner(token)
  const scan = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      if (hasEcho(chunk)) {
        controller.error(new TokenEchoError())
        return
      }
      controller.enqueue(chunk)
    },
  })
  return new Response(response.body.pipeThrough(scan), {
    status: response.status,
    headers: response.headers,
  })
}

/**
 * Ties a transport timeout cancellation to full body completion, error, or cancellation on the
 * original upstream reader, optionally scanning each chunk for an echoed request token.
 */
function cancelOnBodyEnd(response: Response, cancel: () => void, echoToken?: string): Response {
  if (!response.body) {
    cancel()
    return response
  }
  const hasEcho = echoToken ? tokenEchoScanner(echoToken) : undefined
  const reader = response.body.getReader()
  let streamController: ReadableStreamDefaultController<Uint8Array> | undefined
  let finished = false

  const finish = () => {
    if (finished) {
      return
    }
    finished = true
    cancel()
  }

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      streamController = controller
      void reader.closed.then(
        () => {
          finish()
        },
        (error: unknown) => {
          finish()
          streamController?.error(error)
        },
      )
    },
    async pull(controller) {
      try {
        const { done, value } = await reader.read()
        if (done) {
          finish()
          controller.close()
          return
        }
        if (hasEcho?.(value)) {
          finish()
          const error = new TokenEchoError()
          controller.error(error)
          void reader.cancel(error).catch(() => undefined)
          return
        }
        controller.enqueue(value)
      } catch (error) {
        finish()
        controller.error(error)
      }
    },
    async cancel(reason) {
      try {
        await reader.cancel(reason)
      } finally {
        finish()
      }
    },
  })
  return new Response(stream, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  })
}

/**
 * Transport defense in depth, NOT approval or request-journal authority. Only T03 apply may receive this closure.
 * Options apply only to the app's reads; the approval runner's transport keeps the defaults.
 */
export function inventoryTransport(
  input: TargetProfile,
  send: typeof fetch = singleSend,
  options: TransportOptions = {},
) {
  const profile = structuredClone(input)
  const currentCredential = options.credential ?? (() => profile.credential)
  const destination = origin(profile.origin)
  const protectedHosts = profile.protectedOrigins.map((value) => host(origin(value)))
  const protectedExactOrigins = profile.protectedOrigins.map((value) => origin(value).origin)

  const assertBinding = (binding: TargetBinding) => {
    if (binding.targetId !== profile.targetId || binding.contextId !== profile.contextId) {
      throw new Error('target_binding_mismatch')
    }
  }

  async function request(
    path: string,
    method: 'GET' | 'POST' | 'PATCH',
    body?: string | Uint8Array<ArrayBuffer>,
    headers: Record<string, string> = {},
    timeoutMs = 5000,
    signal?: AbortSignal,
  ): Promise<Response> {
    const token = currentCredential()
    const timeout = timeoutSignal(timeoutMs, signal ? { signal } : undefined)
    let response: Response
    try {
      response = await send(new URL(path, destination), {
        method,
        body,
        redirect: 'manual',
        signal: timeout.signal,
        headers: {
          authorization: `Token ${token}`,
          'content-type': 'application/json',
          ...headers,
        },
      })
    } catch (error) {
      timeout.cancel()
      throw error
    }
    if (response.status >= 300 && response.status < 400) {
      try {
        await response.body?.cancel().catch(() => undefined)
      } finally {
        timeout.cancel()
      }
      throw new InventoryTransportError()
    }
    try {
      return cancelOnBodyEnd(response, timeout.cancel, options.refuseEcho ? token : undefined)
    } catch (error) {
      timeout.cancel()
      throw error
    }
  }

  function ownedTargetWritable() {
    // A new deployment's origin is always 127.0.0.1; a retained one may be [::1]. Apply only ever
    // sends to its deployment row's exact origin, whose listener the 0065 trigger binds to one target.
    const literalLoopback =
      destination.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(destination.hostname)
    return literalLoopback && !protectedHosts.includes(host(destination))
  }

  function designatedTargetWritable() {
    // Exact origins, not loopback grouping: the app and the fake share the local stack's loopback.
    const designatedHere =
      isDesignatedOrigin(profile.designatedOrigin) &&
      destination.origin === profile.designatedOrigin
    return designatedHere && !protectedExactOrigins.includes(destination.origin)
  }

  function targetWritable() {
    if (profile.kind === 'owned-disposable') {
      return ownedTargetWritable()
    }
    if (profile.kind === 'designated-inventree') {
      return designatedTargetWritable()
    }
    return false
  }

  function requireWritableTarget() {
    if (!profile.protectedOrigins.length || !targetWritable()) {
      throw new Error('mutation_target_refused')
    }
  }

  /** The stock and media plans predate capability gating and write only to the owned fake. */
  function requireOwnedTarget() {
    requireWritableTarget()
    if (profile.kind !== 'owned-disposable') {
      throw new Error('mutation_target_refused')
    }
  }

  /** A stock create names only fields the capability admits; its tags are never among them. */
  function requireAdmittedStock(bytes: string) {
    const body = JSON.parse(bytes) as Record<string, unknown>
    const fields = Object.keys(body)
    const ordered = effectsAllowed(profile, profile.effectsCapability, 'purchase_order')
    const detailed = effectsAllowed(profile, profile.effectsCapability, 'stock_details')
    const admitted: readonly string[] = [
      ...STOCK_FIELDS,
      ...(detailed ? STOCK_DETAIL_FIELDS : []),
      ...(ordered ? ORDER_STOCK_FIELDS : []),
    ]
    if (!fields.every((field) => admitted.includes(field))) {
      throw new Error('stock_create_fields_refused')
    }
    requireLinkedStock(body, READ_CHECKS)
  }

  function requireOrders(binding: TargetBinding) {
    assertBinding(binding)
    requireWritableTarget()
    if (!effectsAllowed(profile, profile.effectsCapability, 'purchase_order')) {
      throw new Error('effects_capability_refused')
    }
  }

  function requireOwnedMedia(binding: TargetBinding) {
    assertBinding(binding)
    requireOwnedTarget()
    if (!effectsAllowed(profile, profile.attachmentCapability, 'stock_attachment')) {
      throw new Error('attachment_capability_refused')
    }
  }

  return Object.freeze({
    async verifyCandidate(binding: TargetBinding) {
      assertBinding(binding)
      return request('/api/part/?limit=1', 'GET')
    },
    async probe(binding: TargetBinding, signal?: AbortSignal) {
      assertBinding(binding)
      return request(
        '/api/part/?limit=1',
        'GET',
        undefined,
        {},
        CONNECTION_PROBE_TIMEOUT_MS,
        signal,
      )
    },
    /**
     * The API root names the server's version. The probe reads beside it, never instead of it, and
     * designation and the writer check read it first.
     */
    async serverVersion(binding: TargetBinding, signal?: AbortSignal) {
      assertBinding(binding)
      return request('/api/', 'GET', undefined, {}, CONNECTION_PROBE_TIMEOUT_MS, signal)
    },
    /** The user this profile's token authenticates as, for designation and the writer check. */
    async currentUser(binding: TargetBinding) {
      assertBinding(binding)
      return request('/api/user/me/', 'GET')
    },
    /** The role map of this profile's token's user, read once when designating a server. */
    async currentUserRoles(binding: TargetBinding) {
      assertBinding(binding)
      return request('/api/user/me/roles/', 'GET')
    },
    async read(binding: TargetBinding, operation: ReadOperation) {
      assertBinding(binding)
      if (
        !operation ||
        !Object.hasOwn(READ_PATHS, operation.kind) ||
        typeof operation.pk !== 'string' ||
        !new RegExp(PositivePk.pattern!).test(operation.pk) ||
        BigInt(operation.pk) > 9223372036854775807n
      ) {
        throw new Error('read_operation_refused')
      }
      return request(
        inventoryPath(
          READ_PATHS[operation.kind],
          operation.pk,
          operation.kind === 'get_tagged_part',
        ),
        'GET',
      )
    },
    /** `timeoutMs` lets a caller's overall budget shorten, never extend, the request deadline. */
    async list(binding: TargetBinding, operation: ListOperation, timeoutMs = LIST_MAX_TIMEOUT_MS) {
      assertBinding(binding)
      if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > LIST_MAX_TIMEOUT_MS) {
        throw new Error('list_operation_refused')
      }
      return request(listPath(operation), 'GET', undefined, {}, timeoutMs)
    },
    /** Match list reads, under the same bounds and timeout rule as `list`. */
    async matchList(
      binding: TargetBinding,
      operation: MatchListOperation,
      timeoutMs = LIST_MAX_TIMEOUT_MS,
    ) {
      assertBinding(binding)
      return request(matchListPath(operation, timeoutMs), 'GET', undefined, {}, timeoutMs)
    },
    async listNewestStock(binding: TargetBinding, input: NewestStockRead) {
      assertBinding(binding)
      const path = newestStockPath(input)
      return request(path, 'GET', undefined, {}, LIST_MAX_TIMEOUT_MS)
    },
    async listNewestAttachments(binding: TargetBinding, model: RecordFileModel, pk: string) {
      assertBinding(binding)
      const path = newestAttachmentsPath(model, pk)
      return request(path, 'GET', undefined, {}, LIST_MAX_TIMEOUT_MS)
    },
    /** An order, its lines, or a setting it depends on; under the same timeout rule as `list`. */
    async readOrders(
      binding: TargetBinding,
      operation: OrderRead,
      timeoutMs = LIST_MAX_TIMEOUT_MS,
    ) {
      assertBinding(binding)
      if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > LIST_MAX_TIMEOUT_MS) {
        throw new Error('order_read_refused')
      }
      return request(orderReadPath(operation, READ_CHECKS), 'GET', undefined, {}, timeoutMs)
    },
    async sendStock(binding: TargetBinding, retainedRequestBytes: string) {
      assertBinding(binding)
      requireOwnedTarget()
      return request('/api/stock/', 'POST', retainedRequestBytes)
    },

    async readPartAttachmentMetadata(binding: TargetBinding, pk: string) {
      assertBinding(binding)
      if (!new RegExp(PositivePk.pattern!).test(pk) || BigInt(pk) > 9223372036854775807n) {
        throw new Error('part_attachment_read_refused')
      }
      return request(`/api/attachment/${pk}/`, 'GET')
    },
    async readPartAttachmentFile(
      binding: TargetBinding,
      input: { pk: string; partPk: string; path: string },
    ) {
      assertBinding(binding)
      for (const pk of [input.pk, input.partPk]) {
        if (!new RegExp(PositivePk.pattern!).test(pk) || BigInt(pk) > 9223372036854775807n) {
          throw new Error('part_attachment_read_refused')
        }
      }
      const path = qualifiedAttachmentPath(input.path, destination)
      return request(path, 'GET')
    },
    /** The file a Part's retained `image` field names, only under same-origin `/media/part_images/`. */
    async readPartImageFile(binding: TargetBinding, input: { partPk: string; path: string }) {
      assertBinding(binding)
      if (!isPk(input.partPk)) {
        throw new Error('part_image_read_refused')
      }
      return request(qualifiedMediaPath(input.path, destination, '/media/part_images/'), 'GET')
    },
    async sendPartAttachment(binding: TargetBinding, body: Buffer, contentType: string) {
      assertBinding(binding)
      requireWritableTarget()
      if (
        !effectsAllowed(profile, profile.effectsCapability, 'part_attachment') ||
        body.length > MEDIA_SOURCE_MAX_BYTES + 8192 ||
        !/^multipart\/form-data; boundary=bench-[a-f0-9-]+$/.test(contentType)
      ) {
        throw new Error('part_attachment_send_refused')
      }
      return request('/api/attachment/', 'POST', new Uint8Array(body), {
        'content-type': contentType,
      })
    },
    /**
     * The scan of one run's own `bi1:` key: classed as a read because it changes no inventory
     * record. Any other value or body field is refused before transport.
     */
    async scanOwnKey(binding: KeyedBinding, body: unknown) {
      assertBinding(binding)
      const barcode = ownKeyScanBody(body, binding.originalSourceKey)
      requireWritableTarget()
      if (!effectsAllowed(profile, profile.effectsCapability, 'link_stock_barcode')) {
        throw new Error('effects_capability_refused')
      }
      return request('/api/barcode/', 'POST', JSON.stringify({ barcode }))
    },
    /** Links the run's own key to one stock item, named as a number as InvenTree requires. */
    async sendStockLink(binding: KeyedBinding, barcode: string, stockPk: string) {
      assertBinding(binding)
      requireWritableTarget()
      if (!effectsAllowed(profile, profile.effectsCapability, 'link_stock_barcode')) {
        throw new Error('effects_capability_refused')
      }
      if (
        !ownKey(barcode, binding.originalSourceKey) ||
        !isPk(stockPk) ||
        !Number.isSafeInteger(Number(stockPk))
      ) {
        throw new Error('barcode_link_refused')
      }
      return request(
        '/api/barcode/link/',
        'POST',
        JSON.stringify({ barcode, stockitem: Number(stockPk) }),
      )
    },
    /** One stock item with its tags, read before and after its tags update. */
    async readTaggedStock(binding: TargetBinding, stockPk: string) {
      assertBinding(binding)
      requireWritableTarget()
      if (!effectsAllowed(profile, profile.effectsCapability, 'stock_tags') || !isPk(stockPk)) {
        throw new Error('effects_read_refused')
      }
      return request(inventoryPath('stock', stockPk, true), 'GET')
    },
    /** Replaces one stock item's tags; no other field may be named. */
    async sendStockTags(binding: TargetBinding, stockPk: string, tags: readonly string[]) {
      assertBinding(binding)
      requireWritableTarget()
      if (!effectsAllowed(profile, profile.effectsCapability, 'stock_tags')) {
        throw new Error('effects_capability_refused')
      }
      if (!isPk(stockPk) || !tags.length || !approvedTagNamesValid(tags)) {
        throw new Error('stock_tags_send_refused')
      }
      return request(inventoryPath('stock', stockPk, true), 'PATCH', JSON.stringify({ tags }))
    },
    /** A stock attachment: one multipart create naming `stockitem` on the shared endpoint. */
    async sendStockAttachment(binding: TargetBinding, body: Buffer, contentType: string) {
      assertBinding(binding)
      requireWritableTarget()
      if (!effectsAllowed(profile, profile.effectsCapability, 'stock_attachment')) {
        throw new Error('effects_capability_refused')
      }
      if (body.length > MEDIA_SOURCE_MAX_BYTES + 8192 || !MULTIPART.test(contentType)) {
        throw new Error('stock_attachment_send_refused')
      }
      return request('/api/attachment/', 'POST', new Uint8Array(body), {
        'content-type': contentType,
      })
    },
    /** A manufacturer part's datasheet: one multipart create naming `manufacturerpart`. */
    async sendManufacturerDatasheet(binding: TargetBinding, body: Buffer, contentType: string) {
      assertBinding(binding)
      requireWritableTarget()
      if (!effectsAllowed(profile, profile.effectsCapability, 'manufacturer_datasheet')) {
        throw new Error('effects_capability_refused')
      }
      if (body.length > MEDIA_SOURCE_MAX_BYTES + 8192 || !MULTIPART.test(contentType)) {
        throw new Error('manufacturer_datasheet_send_refused')
      }
      return request('/api/attachment/', 'POST', new Uint8Array(body), {
        'content-type': contentType,
      })
    },
    /** A provenance file: one multipart create naming its record's model. */
    async sendRecordFile(binding: TargetBinding, body: Buffer, contentType: string) {
      assertBinding(binding)
      requireWritableTarget()
      if (!effectsAllowed(profile, profile.effectsCapability, 'record_file')) {
        throw new Error('effects_capability_refused')
      }
      if (body.length > MAX_RECORD_FILE_BYTES + 8192 || !MULTIPART.test(contentType)) {
        throw new Error('record_file_send_refused')
      }
      return request('/api/attachment/', 'POST', new Uint8Array(body), {
        'content-type': contentType,
      })
    },
    /** Issues or completes one order. Nothing may be named, so lines outstanding are never accepted. */
    async sendOrderAction(
      binding: TargetBinding,
      action: 'issue' | 'complete',
      orderPk: string,
      retainedRequestBytes: string,
    ) {
      requireOrders(binding)
      if (
        !['issue', 'complete'].includes(action) ||
        !isPk(orderPk) ||
        retainedRequestBytes !== '{}'
      ) {
        throw new Error('order_send_refused')
      }
      return request(`/api/order/po/${orderPk}/${action}/`, 'POST', retainedRequestBytes)
    },
    /** Receives one line of an order under the run's own key. */
    async sendReceive(binding: KeyedBinding, orderPk: string, retainedRequestBytes: string) {
      requireOrders(binding)
      if (!isPk(orderPk)) {
        throw new Error('order_send_refused')
      }
      requireReceive(retainedRequestBytes, READ_CHECKS, (value) =>
        ownKey(value, binding.originalSourceKey),
      )
      return request(`/api/order/po/${orderPk}/receive/`, 'POST', retainedRequestBytes)
    },
    /** A file on an order: one multipart create, within InvenTree's own upload limit. */
    async sendOrderFile(binding: TargetBinding, body: Buffer, contentType: string) {
      requireOrders(binding)
      if (body.length > INVENTREE_UPLOAD_LIMIT_BYTES + 8192 || !MULTIPART.test(contentType)) {
        throw new Error('order_file_send_refused')
      }
      return request('/api/attachment/', 'POST', new Uint8Array(body), {
        'content-type': contentType,
      })
    },
    async sendCompanyWithImage(binding: TargetBinding, body: Buffer, contentType: string) {
      assertBinding(binding)
      requireWritableTarget()
      if (
        !effectsAllowed(profile, profile.effectsCapability, 'create_company') ||
        body.length > MEDIA_SOURCE_MAX_BYTES + 8192 ||
        !/^multipart\/form-data; boundary=bench-[a-f0-9-]+$/.test(contentType)
      ) {
        throw new Error('company_image_send_refused')
      }
      return request('/api/company/', 'POST', new Uint8Array(body), {
        'content-type': contentType,
      })
    },
    /** Sets an existing or just-created Part's image: one multipart PATCH of its `image` field. */
    async sendPartImage(binding: TargetBinding, partPk: string, body: Buffer, contentType: string) {
      assertBinding(binding)
      requireWritableTarget()
      if (!effectsAllowed(profile, profile.effectsCapability, 'part_image')) {
        throw new Error('effects_capability_refused')
      }
      if (
        !isPk(partPk) ||
        body.length > MEDIA_SOURCE_MAX_BYTES + 8192 ||
        !MULTIPART.test(contentType)
      ) {
        throw new Error('part_image_send_refused')
      }
      return request(inventoryPath('part', partPk), 'PATCH', new Uint8Array(body), {
        'content-type': contentType,
      })
    },
    /** A datasheet fill's one multipart Part attachment create. */
    async sendDatasheet(binding: TargetBinding, body: Buffer, contentType: string) {
      assertBinding(binding)
      requireWritableTarget()
      if (!effectsAllowed(profile, profile.effectsCapability, 'datasheet_fill')) {
        throw new Error('effects_capability_refused')
      }
      if (body.length > MEDIA_SOURCE_MAX_BYTES + 8192 || !MULTIPART.test(contentType)) {
        throw new Error('datasheet_send_refused')
      }
      return request('/api/attachment/', 'POST', new Uint8Array(body), {
        'content-type': contentType,
      })
    },
    /** A key parameter fill: a create of a missing row, or a PATCH of one empty row's value. */
    async sendParameterFill(
      binding: TargetBinding,
      target: { mode: 'create' } | { mode: 'update'; pk: string },
      retainedRequestBytes: string,
    ) {
      assertBinding(binding)
      requireWritableTarget()
      if (!effectsAllowed(profile, profile.effectsCapability, 'parameter_fill')) {
        throw new Error('effects_capability_refused')
      }
      if (target.mode === 'create') {
        return request('/api/parameter/', 'POST', retainedRequestBytes)
      }
      if (target.mode !== 'update' || !isPk(target.pk)) {
        throw new Error('parameter_fill_send_refused')
      }
      return request(inventoryPath('parameter', target.pk), 'PATCH', retainedRequestBytes)
    },
    /** A changed parameter: a PATCH of one row's value and nothing else. */
    async sendParameterChange(binding: TargetBinding, pk: string, retainedRequestBytes: string) {
      assertBinding(binding)
      requireWritableTarget()
      if (!effectsAllowed(profile, profile.effectsCapability, 'existing_part_change')) {
        throw new Error('effects_capability_refused')
      }
      if (!isPk(pk)) {
        throw new Error('parameter_change_send_refused')
      }
      return request(inventoryPath('parameter', pk), 'PATCH', retainedRequestBytes)
    },
    async sendSupported(
      binding: TargetBinding,
      kind: SupportedMutationKind,
      retainedRequestBytes: string,
    ) {
      assertBinding(binding)
      requireWritableTarget()
      if (
        !effectsAllowed(profile, profile.effectsCapability, gateOf(kind)) ||
        kind === 'part_attachment' ||
        STAGE_KINDS.includes(kind) ||
        !Object.hasOwn(SUPPORTED_PATHS, kind)
      ) {
        throw new Error('effects_capability_refused')
      }
      if (kind === 'create_stock') {
        requireAdmittedStock(retainedRequestBytes)
      }
      if (kind === 'stock_note') {
        requireStockNote(retainedRequestBytes)
      }
      if (isOrderCreate(kind)) {
        requireOrderCreate(kind, retainedRequestBytes, READ_CHECKS)
      }
      return request(
        inventoryPath(
          SUPPORTED_PATHS[kind as keyof typeof SUPPORTED_PATHS],
          undefined,
          kind === 'create_part',
        ),
        'POST',
        retainedRequestBytes,
      )
    },
    async readSupported(binding: TargetBinding, kind: SupportedMutationKind, pk: string) {
      assertBinding(binding)
      requireWritableTarget()
      if (
        !effectsAllowed(profile, profile.effectsCapability, gateOf(kind)) ||
        kind === 'part_attachment' ||
        kind === 'datasheet_fill' ||
        !Object.hasOwn(SUPPORTED_PATHS, kind) ||
        !isPk(pk)
      ) {
        throw new Error('effects_read_refused')
      }
      return request(
        inventoryPath(
          SUPPORTED_PATHS[kind as keyof typeof SUPPORTED_PATHS],
          pk,
          // InvenTree leaves tags out of a plain read of either.
          kind === 'create_part' || kind === 'create_order',
        ),
        'GET',
      )
    },
    async sendAttachment(binding: TargetBinding, metadata: AttachmentWire, bytes: Buffer) {
      requireOwnedMedia(binding)
      checkedAttachmentWire(metadata, bytes)
      return request('/api/stock/attachment/', 'POST', new Uint8Array(bytes), {
        'content-type': 'application/octet-stream',
        'x-bench-artifact': metadata.artifactKey,
        'x-bench-stock': metadata.stockPk,
        'x-bench-sha256': metadata.digest,
        'x-bench-byte-size': metadata.byteSize,
        'x-bench-media-type': metadata.mediaType,
      })
    },

    async readAttachment(binding: TargetBinding, operation: AttachmentRead) {
      requireOwnedMedia(binding)
      if (operation.kind === 'lookup_attachment') {
        if (!new RegExp(Id.pattern!).test(operation.artifactKey)) {
          throw new Error('attachment_read_refused')
        }
        return request(`/api/stock/attachment/artifact/${operation.artifactKey}/`, 'GET')
      }
      if (
        !new RegExp(PositivePk.pattern!).test(operation.pk) ||
        BigInt(operation.pk) > 9223372036854775807n
      ) {
        throw new Error('attachment_read_refused')
      }
      const suffix = operation.kind === 'download_attachment' ? 'download/' : ''
      if (!['get_attachment', 'download_attachment'].includes(operation.kind)) {
        throw new Error('attachment_read_refused')
      }
      return request(`/api/stock/attachment/${operation.pk}/${suffix}`, 'GET')
    },
  })
}

export interface AttachmentWire {
  artifactKey: string
  stockPk: string
  digest: string
  byteSize: string
  mediaType: 'image/jpeg' | 'image/png' | 'application/pdf'
}

export type AttachmentRead =
  | { kind: 'lookup_attachment'; artifactKey: string }
  | { kind: 'get_attachment' | 'download_attachment'; pk: string }

function checkedAttachmentWire(metadata: AttachmentWire, bytes: Buffer) {
  const validIdentity =
    new RegExp(Id.pattern!).test(metadata.artifactKey) &&
    new RegExp(PositivePk.pattern!).test(metadata.stockPk) &&
    BigInt(metadata.stockPk) <= 9223372036854775807n
  const validBytes =
    bytes.length > 0 &&
    bytes.length <= MEDIA_SOURCE_MAX_BYTES &&
    metadata.byteSize === String(bytes.length) &&
    new RegExp(Digest.pattern!).test(metadata.digest) &&
    createHash('sha256').update(bytes).digest('hex') === metadata.digest
  if (
    !validIdentity ||
    !validBytes ||
    !['image/jpeg', 'image/png', 'application/pdf'].includes(metadata.mediaType)
  ) {
    throw new Error('attachment_request_refused')
  }
}

/** A binding that names the run's source, whose `bi1:` keys are the only barcodes it may send. */
type KeyedBinding = TargetBinding & { originalSourceKey: string }

const ID = new RegExp(Id.pattern!)

/** `bi1:<originalSourceKey>:<contributionKey>` (`contributionBarcode`), for this run's source. */
function ownKey(value: unknown, originalSourceKey: string): value is string {
  if (typeof value !== 'string' || !ID.test(originalSourceKey)) {
    return false
  }
  const parts = value.split(':')
  return (
    parts.length === 3 && parts[0] === 'bi1' && parts[1] === originalSourceKey && ID.test(parts[2])
  )
}

function ownKeyScanBody(body: unknown, originalSourceKey: string) {
  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    Object.keys(body).join(',') !== 'barcode' ||
    !ownKey((body as { barcode: unknown }).barcode, originalSourceKey)
  ) {
    throw new Error('barcode_scan_refused')
  }
  return (body as { barcode: string }).barcode
}

function inventoryPath(family: string, pk?: string, tags = false) {
  const path = pk ? `/api/${family}/${pk}/` : `/api/${family}/`
  return tags ? `${path}?tags=true` : path
}

export type SupportedMutationKind =
  | 'create_part'
  | 'parameter'
  | 'manufacturer'
  | 'supplier'
  | 'create_stock'
  | 'part_attachment'
  | 'create_location'
  | 'create_company'
  | CatalogueMutationKind
  | ExistingPartMutationKind
  | OrderCreateKind
  | 'part_image'
  | 'datasheet_fill'
  | 'parameter_fill'
  | 'link_stock_barcode'
  | 'stock_tags'
  | 'stock_note'
  | 'stock_attachment'
  | 'manufacturer_datasheet'
/** The creates of a batch's catalogue drafts, all admitted together as `catalogue_create`. */
type CatalogueMutationKind =
  'create_category' | 'create_template' | 'create_category_link' | 'create_manufacturer'
const CATALOGUE_KINDS: readonly string[] = [
  'create_category',
  'create_template',
  'create_category_link',
  'create_manufacturer',
] satisfies CatalogueMutationKind[]

/** The changes to what an existing Part has, all admitted together as `existing_part_change`. */
type ExistingPartMutationKind = 'parameter_change' | 'add_manufacturer_part' | 'add_supplier_part'
const EXISTING_PART_KINDS: readonly string[] = [
  'parameter_change',
  'add_manufacturer_part',
  'add_supplier_part',
] satisfies ExistingPartMutationKind[]

/** The gate a supported create or its read is admitted under. */
function gateOf(kind: SupportedMutationKind): CapabilityKind {
  if (CATALOGUE_KINDS.includes(kind)) {
    return 'catalogue_create'
  }
  if (isOrderCreate(kind)) {
    return 'purchase_order'
  }
  return EXISTING_PART_KINDS.includes(kind)
    ? 'existing_part_change'
    : (kind as Exclude<
        SupportedMutationKind,
        CatalogueMutationKind | ExistingPartMutationKind | OrderCreateKind
      >)
}

/** A note goes on one stock item, with the one title, and names nothing else. */
function requireStockNote(bytes: string) {
  const note = JSON.parse(bytes) as Record<string, unknown>
  const { model_type: model, model_id: item, title, content } = note
  if (
    Object.keys(note).length !== 4 ||
    model !== 'stockitem' ||
    !Number.isSafeInteger(item) ||
    !isPk(String(item)) ||
    title !== STOCK_NOTE_TITLE ||
    typeof content !== 'string' ||
    !content
  ) {
    throw new Error('stock_note_refused')
  }
}

const STOCK_FIELDS = ['part', 'quantity', 'location', 'barcode'] as const
const STAGE_KINDS: readonly SupportedMutationKind[] = [
  'part_image',
  'datasheet_fill',
  'parameter_fill',
  'parameter_change',
]
const MULTIPART = /^multipart\/form-data; boundary=bench-[a-f0-9-]+$/

/** A send needs a capability its manifest admits it under, held by this profile's kind. */
function effectsAllowed(
  profile: Pick<TargetProfile, 'kind'>,
  capability: string | undefined,
  kind: CapabilityKind,
) {
  return capabilityHeldBy(capability, profile.kind) && capabilityAdmits(capability, kind)
}

const SUPPORTED_PATHS = {
  part_image: 'part',
  parameter_fill: 'parameter',
  parameter_change: 'parameter',
  add_manufacturer_part: 'company/part/manufacturer',
  add_supplier_part: 'company/part',
  create_location: 'stock/location',
  create_company: 'company',
  create_category: 'part/category',
  create_template: 'parameter/template',
  create_category_link: 'part/category/parameters',
  create_manufacturer: 'company',
  create_part: 'part',
  parameter: 'parameter',
  manufacturer: 'company/part/manufacturer',
  supplier: 'company/part',
  part_attachment: 'attachment',
  create_stock: 'stock',
  stock_note: 'note',
  create_order: 'order/po',
  create_order_line: 'order/po-line',
  order_note: 'note',
} as const satisfies Partial<Record<SupportedMutationKind, string>>

/** Only metadata-bound same-origin local media is supported; signed/custom storage URLs fail closed. */
export function qualifiedAttachmentPath(value: string, destination: URL) {
  return qualifiedMediaPath(value, destination, '/media/attachments/')
}

function qualifiedMediaPath(value: string, destination: URL, prefix: string) {
  if (typeof value !== 'string' || value.length > 2048 || /[\\\x00-\x20\x7f]/.test(value)) {
    throw new Error('part_attachment_path_refused')
  }
  let decoded: string
  try {
    decoded = decodeURIComponent(value)
  } catch {
    throw new Error('part_attachment_path_refused')
  }
  if (
    decoded.includes('\\') ||
    decoded.split('/').some((segment) => segment === '.' || segment === '..')
  ) {
    throw new Error('part_attachment_path_refused')
  }
  const url = new URL(value, destination)
  if (
    url.origin !== destination.origin ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !url.pathname.startsWith(prefix)
  ) {
    throw new Error('part_attachment_path_refused')
  }
  return url.pathname
}
