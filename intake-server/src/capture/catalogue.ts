import { clock } from '#/time/clock.ts'
import {
  CATALOGUE_CANDIDATE_LIMIT,
  CATALOGUE_QUERY_MAX_CHARACTERS,
  CATALOGUE_SEARCH_PAGE_SIZE,
  CATEGORY_PATH_MAX_CHARACTERS,
  validate,
  type CatalogueCandidatesDto,
  type CatalogueModelDto,
  type CatalogueRecordDto,
  type CatalogueSearchDto,
} from '@invimport/contracts'
import { strictJson } from '@invimport/contracts/json'
import type { ListOperation, ReadOperation } from '#/inventory/transport.ts'
import { readBoundedBody } from './bounded-body.ts'
import { storableText } from '#/db/storable-text.ts'
import { fail } from './model.ts'
import { usableForParts } from './part-spec.ts'
import { IntakeError, type ErrorContext } from '#/errors/intake-error.ts'
import { log } from '#/events/log.ts'

export type { ListOperation }

export type CatalogueRecordLookup =
  | { status: 'found'; record: CatalogueRecordDto }
  | { status: 'not_found' }
  | { status: 'unavailable' }

export interface CatalogueReader {
  search(model: CatalogueModelDto, query: string, limit?: number): Promise<CatalogueSearchDto>
  candidates(model: CatalogueModelDto): Promise<CatalogueCandidatesDto>
  /** One record by PK, for saved defaults: a missing or unreachable record is a status, not an error. */
  record(model: CatalogueModelDto, pk: string): Promise<CatalogueRecordLookup>
}

export interface CatalogueTarget {
  /** `timeoutMs` bounds the whole request, including waiting for response headers. */
  list: (operation: ListOperation, timeoutMs: number) => Promise<Response>
  read: (operation: ReadOperation) => Promise<Response>
  targetContextId: string
}

const PAGE_BODY_MAX_BYTES = 512 * 1024
const DETAIL_BODY_MAX_BYTES = 64 * 1024
const BODY_DEADLINE_MS = 5000
const SNAPSHOT_PAGE_SIZE = 100
const SNAPSHOT_DEADLINE_MS = 15000
/** Per-process bound on concurrent catalogue reads, so typing cannot fan out target traffic. */
const MAX_CONCURRENT_READS = 2
const MAX_PK = 9223372036854775807n
const NUMERIC_ID = /^[1-9][0-9]{0,18}$/
const TEXT_MAX_CHARACTERS = 2048

/**
 * Raised for any target response that is not exactly the admitted shape. Its stack names the
 * check that refused it; its context carries the answer's status when that was the reason.
 */
class InvalidCatalogueResponse extends IntakeError {
  readonly code = 'catalogue_response_invalid'

  constructor(context?: ErrorContext) {
    super('catalogue_response_invalid', { context })
  }
}

function invalid(context?: ErrorContext): never {
  throw new InvalidCatalogueResponse(context)
}

function exactPk(value: unknown): string {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    invalid()
  }
  return String(value)
}

function boundedText(value: unknown, { required }: { required: boolean }): string {
  if (value === null && !required) {
    return ''
  }
  // Text a record or observation can't store, such as NUL or an unpaired surrogate, is refused.
  if (
    typeof value !== 'string' ||
    [...value].length > TEXT_MAX_CHARACTERS ||
    !storableText(value)
  ) {
    invalid()
  }
  if (required && (value.length === 0 || [...value].length > 256)) {
    invalid()
  }
  return value
}

/** The fields every kind of record has. */
type Common = Pick<CatalogueRecordDto, 'pk' | 'name' | 'description'>

function decodeCompany(
  kind: 'supplier' | 'manufacturer',
  common: Common,
  row: Record<string, unknown>,
): CatalogueRecordDto | null {
  const { is_supplier: supplier, is_manufacturer: manufacturer } = row
  if (typeof supplier !== 'boolean' || typeof manufacturer !== 'boolean') {
    invalid()
  }
  if (kind === 'supplier') {
    return supplier ? { kind, ...common, manufacturer } : null
  }
  return manufacturer ? { kind, ...common, supplier } : null
}

function decodeTemplate(common: Common, row: Record<string, unknown>): CatalogueRecordDto | null {
  const { enabled, model_type } = row
  if (typeof enabled !== 'boolean' || (model_type !== null && typeof model_type !== 'string')) {
    invalid()
  }
  const units = boundedText(row.units, { required: false })
  return usableForParts({ enabled, model_type })
    ? { kind: 'parameter_template', ...common, units }
    : null
}

function decodePart(common: Common, row: Record<string, unknown>): CatalogueRecordDto {
  const { active, virtual } = row
  if (typeof active !== 'boolean' || typeof virtual !== 'boolean') {
    invalid()
  }
  const ipn = boundedText(row.IPN, { required: false })
  return { kind: 'part', ...common, ipn, active, virtual }
}

/** A row as its record, or null for one without the role or use the model asks for. */
function decodeRecord(model: CatalogueModelDto, value: unknown): CatalogueRecordDto | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    invalid()
  }
  const row = value as Record<string, unknown>
  const pk = exactPk(row.pk)
  const name = boundedText(row.name, { required: true })
  const description = boundedText(row.description ?? null, { required: false })
  if (model === 'location' || model === 'category') {
    const parent = row.parent === null ? null : exactPk(row.parent)
    if (typeof row.structural !== 'boolean') {
      invalid()
    }
    const placed = { parent_pk: parent, structural: row.structural }
    if (model === 'category') {
      // As for a location, a blank path is allowed; the name alone then places it.
      const path = boundedText(row.pathstring, { required: false }) || name
      if ([...path].length > CATEGORY_PATH_MAX_CHARACTERS) {
        invalid()
      }
      return { kind: 'category', pk, name, description, path, ...placed }
    }
    // TODO(#1537): nothing reads a location's `structural`, so stock there is refused at the write.
    const path = boundedText(row.pathstring, { required: false })
    return { kind: 'location', pk, name, description, path, ...placed }
  }
  const common = { pk, name, description }
  if (model === 'part') {
    return decodePart(common, row)
  }
  return model === 'parameter_template'
    ? decodeTemplate(common, row)
    : decodeCompany(model, common, row)
}

async function responseBytes(response: Response, maxBytes: number, deadlineMs = BODY_DEADLINE_MS) {
  // The answer is already unusable in both cases; a failed cancel cannot change that.
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => undefined)
    invalid({ status: response.status, body: response.body !== null })
  }
  if (deadlineMs <= 0) {
    await response.body.cancel().catch(() => undefined)
    invalid({ reason: 'deadline_spent' })
  }
  return readBoundedBody(response.body, maxBytes, deadlineMs)
}

interface Page {
  count: number
  records: CatalogueRecordDto[]
}

async function decodePage(
  model: CatalogueModelDto,
  response: Response,
  operation: ListOperation,
  deadlineMs: number,
): Promise<Page> {
  const bytes = await responseBytes(response, PAGE_BODY_MAX_BYTES, deadlineMs)
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  const value: unknown = strictJson(text, PAGE_BODY_MAX_BYTES)
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    invalid()
  }
  const envelope = value as Record<string, unknown>
  const count = envelope.count
  const results = envelope.results
  // Upstream next/previous URLs are deliberately ignored; offsets are rebuilt locally.
  const linksValid = [envelope.next, envelope.previous].every(
    (link) => link === null || typeof link === 'string',
  )
  if (
    typeof count !== 'number' ||
    !Number.isSafeInteger(count) ||
    count < 0 ||
    !Array.isArray(results) ||
    results.length > operation.limit ||
    count < operation.offset + results.length ||
    !linksValid
  ) {
    invalid()
  }
  const records: CatalogueRecordDto[] = []
  for (const row of results) {
    const record = decodeRecord(model, row)
    if (record === null) {
      // The target ignored the list's filter, so its results can't be trusted.
      invalid()
    }
    records.push(record)
  }
  return { count, records }
}

const LIST_KINDS = {
  location: 'list_locations',
  supplier: 'list_supplier_companies',
  category: 'list_categories',
  manufacturer: 'list_manufacturer_companies',
  parameter_template: 'list_parameter_templates',
  part: 'list_parts',
} as const satisfies Record<CatalogueModelDto, ListOperation['kind']>

export function isCatalogueModel(model: string): model is CatalogueModelDto {
  return Object.hasOwn(LIST_KINDS, model)
}

const DETAIL_KINDS = {
  location: 'get_location',
  supplier: 'get_company',
  category: 'get_category',
  manufacturer: 'get_company',
  parameter_template: 'get_parameter_template',
  part: 'get_part',
} as const satisfies Record<CatalogueModelDto, ReadOperation['kind']>

function requireQuery(query: string) {
  const valid =
    typeof query === 'string' &&
    query.length >= 1 &&
    [...query].length <= CATALOGUE_QUERY_MAX_CHARACTERS &&
    !/[\x00-\x1f\x7f]/.test(query)
  if (!valid) {
    fail('invalid_catalogue_query', 400)
  }
}

function numericId(query: string) {
  return NUMERIC_ID.test(query) && BigInt(query) <= MAX_PK ? query : null
}

export function catalogueReader(target: CatalogueTarget): CatalogueReader {
  let inFlight = 0

  async function bounded<T>(work: () => Promise<T>): Promise<T> {
    if (inFlight >= MAX_CONCURRENT_READS) {
      fail('catalogue_busy', 429)
    }
    inFlight += 1
    try {
      return await work()
    } catch (error) {
      // Invalid shapes and transport, body or decoder failures are all unavailability,
      // never an empty catalogue. The refusal carries none of this, so the cause is logged.
      log.warn({ event: 'catalogue_read_failed', refusal_code: 'catalogue_unavailable', error })
      return fail('catalogue_unavailable', 503)
    } finally {
      inFlight -= 1
    }
  }

  async function listPage(
    model: CatalogueModelDto,
    operation: ListOperation,
    deadlineMs = BODY_DEADLINE_MS,
  ) {
    return decodePage(model, await target.list(operation, deadlineMs), operation, deadlineMs)
  }

  async function exactId(model: CatalogueModelDto, pk: string) {
    const response = await target.read({ kind: DETAIL_KINDS[model], pk })
    if (response.status === 404) {
      await response.body?.cancel().catch(() => undefined)
      return { status: 'not_found' as const }
    }
    const bytes = await responseBytes(response, DETAIL_BODY_MAX_BYTES)
    const value: unknown = strictJson(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    // Another record's answer is invalid, never this record's absence.
    if (
      !value ||
      typeof value !== 'object' ||
      exactPk((value as Record<string, unknown>).pk) !== pk
    ) {
      invalid()
    }
    const record = decodeRecord(model, value)
    if (record === null) {
      return { status: 'not_found' as const }
    }
    if (record.pk !== pk) {
      invalid()
    }
    return { status: 'found' as const, record }
  }

  async function record(model: CatalogueModelDto, pk: string): Promise<CatalogueRecordLookup> {
    if (inFlight >= MAX_CONCURRENT_READS) {
      return { status: 'unavailable' }
    }
    inFlight += 1
    try {
      return await exactId(model, pk)
    } catch {
      return { status: 'unavailable' }
    } finally {
      inFlight -= 1
    }
  }

  async function search(
    model: CatalogueModelDto,
    query: string,
    limit = CATALOGUE_SEARCH_PAGE_SIZE,
  ): Promise<CatalogueSearchDto> {
    requireQuery(query)
    const result = await bounded(async () => {
      const operation = {
        kind: LIST_KINDS[model],
        limit,
        offset: 0,
        search: query,
      }
      const page = await listPage(model, operation)
      const id = numericId(query)
      const exact = id === null ? { status: 'not_requested' as const } : await exactId(model, id)
      return {
        model,
        target_context_id: target.targetContextId,
        query,
        results: page.records,
        coverage: {
          loaded: page.records.length,
          total: page.count,
          truncated: page.count > page.records.length,
        },
        exact_id: exact,
      }
    })
    validate('CatalogueSearch', result)
    return result
  }

  /** Name-ordered snapshot independent of strict search, so typo matches can still be ranked. */
  async function candidates(model: CatalogueModelDto): Promise<CatalogueCandidatesDto> {
    const result = await bounded(async () => {
      const deadline = clock.now() + SNAPSHOT_DEADLINE_MS
      const byPk = new Map<string, CatalogueRecordDto>()
      let total = 0
      let exhausted = false
      for (let offset = 0; offset < CATALOGUE_CANDIDATE_LIMIT; offset += SNAPSHOT_PAGE_SIZE) {
        const limit = Math.min(SNAPSHOT_PAGE_SIZE, CATALOGUE_CANDIDATE_LIMIT - offset)
        const operation = { kind: LIST_KINDS[model], limit, offset }
        // Every request and body read gets only what remains of the whole snapshot budget.
        const requestBudget = Math.min(BODY_DEADLINE_MS, Math.floor(deadline - clock.now()))
        if (requestBudget < 1) {
          invalid()
        }
        const response = await target.list(operation, requestBudget)
        const bodyBudget = Math.min(BODY_DEADLINE_MS, Math.floor(deadline - clock.now()))
        const page = await decodePage(model, response, operation, bodyBudget)
        if (clock.now() > deadline) {
          invalid()
        }
        total = page.count
        for (const record of page.records) {
          if (!byPk.has(record.pk)) {
            byPk.set(record.pk, record)
          }
        }
        if (page.records.length < limit || offset + limit >= page.count) {
          exhausted = byPk.size >= page.count
          break
        }
      }
      const records = [...byPk.values()].slice(0, CATALOGUE_CANDIDATE_LIMIT)
      return {
        model,
        target_context_id: target.targetContextId,
        candidates: records,
        coverage: { loaded: records.length, total, truncated: !exhausted },
      }
    })
    validate('CatalogueCandidates', result)
    return result
  }

  return { search, candidates, record }
}
