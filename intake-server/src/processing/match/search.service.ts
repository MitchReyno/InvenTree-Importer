import { clock } from '#/time/clock.ts'
import type { Pool } from 'pg'
import type {
  CaptureSnapshotDto,
  MatchCandidateDto,
  MatchContributionHitDto,
  MatchKeyDto,
  MatchMissingDto,
  MatchPartCandidateDto,
  MatchQuestionNoteDto,
  MatchReasonDto,
} from '@invimport/contracts'
import {
  MAX_MATCH_CANDIDATES,
  MAX_MATCH_CANDIDATE_STOCK,
  MAX_MATCH_STOCK_LOCATIONS,
  validate,
} from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { isDatasheetAttachment } from '#/inventory/datasheet.ts'
import { proveCompleteList, type ListScope } from '#/inventory/complete-list.ts'
import { captureInTransaction } from '#/capture/capture.service.ts'
import { PART_ATTACHMENT_MODEL, PART_PARAMETER_MODEL } from '#/inventory/match-reads.ts'
import type { MatchRecordResult } from '#/inventory/read-replies.ts'
import type {
  MatchCategory,
  MatchManufacturerPart,
  MatchPart,
  MatchPartDetail,
  MatchReader,
} from '#/inventory/match-reads.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { identityProposals } from './identity.service.ts'
import { companiesAgree, mpnKey, searchable, searchedKeys, selectedPartPk } from './keys.ts'
import {
  competingLots,
  contributionApprovals,
  type ContributionApproval,
} from './local-reads.service.ts'
import { verdictOf, type CapturePart, type MatchResult, type PartIdentity } from './outcome.ts'
import type { MatchRequest } from './state.service.ts'
import { IntakeError } from '#/errors/intake-error.ts'

/**
 * Rows one read returns, the transport's largest page. A key matching more can't be proved
 * complete in one response, so the search settles as unavailable rather than as no match.
 */
const SEARCH_PAGE = 100
/** The transport's bound on a text filter, in code points. */
const MATCH_FILTER_MAX_CHARACTERS = 100
/** The contract quotes at most 16 reasons per candidate. */
const MAX_MATCHED_BY = 16
/** Category depth walked for inherited parameter mappings. */
const MAX_CATEGORY_DEPTH = 16
/** One search's reads must finish within this budget, or it settles as unavailable. */
export const MATCH_SEARCH_BUDGET_MS = 30_000

/**
 * How much of a search's result is kept, and read. A question shows the operator at most five
 * Parts, each with at most five stock items and what it lacks. Pass 3 keeps every Part and stock
 * item the bounded reads return, so nothing past what a question showed can escape its
 * comparison; it reads what a Part lacks only for the lot's target, the one its plan writes to.
 */
export type CandidateScope =
  | { kind: 'question' }
  | {
      kind: 'validation'
      /** The lot's add-stock or fill target, or null. */ target: string | null
    }

export const QUESTION_SCOPE: CandidateScope = { kind: 'question' }

function partCap(scope: CandidateScope) {
  return scope.kind === 'question' ? MAX_MATCH_CANDIDATES : Number.POSITIVE_INFINITY
}

function stockCap(scope: CandidateScope) {
  return scope.kind === 'question' ? MAX_MATCH_CANDIDATE_STOCK : Number.POSITIVE_INFINITY
}

/** Whether a candidate Part's gaps and stock locations are read: always for a question. */
function detailed(scope: CandidateScope, partPk: string) {
  return scope.kind === 'question' || scope.target === partPk
}

/** A read that failed: the whole search settles as couldn't search. */
class Unavailable extends IntakeError {
  readonly code = 'match_search_unavailable'
}

interface Hit {
  part: MatchPart
  matched: { key: MatchKeyDto; reason: MatchReasonDto }[]
  exact: boolean
  /** The Part's manufacturer Parts that matched. */
  makers: MatchManufacturerPart[]
}

/** What a Part lists, once each. `count` is how many it has, when that was read. */
function partIdentity(
  partPk: string,
  rows: readonly MatchManufacturerPart[],
  count: number | undefined,
): PartIdentity {
  const listed = [...new Map(rows.map((row) => [row.pk, row])).values()]
  return {
    part_pk: partPk,
    makers: listed.map((row) => ({
      ...(row.MPN?.trim() ? { mpn: row.MPN.trim() } : {}),
      manufacturer: { pk: row.manufacturer, name: row.manufacturer_name },
    })),
    complete: listed.length === count,
  }
}

function budgeted(deadline: number, now: number) {
  const left = Math.floor(deadline - now)
  if (left < 1) {
    throw new Unavailable()
  }
  return Math.min(left, 5000)
}

async function rows<T>(
  read: Promise<{ kind: 'found'; rows: T[]; count: number } | { kind: 'unavailable' }>,
) {
  const result = await read
  if (result.kind !== 'found') {
    throw new Unavailable()
  }
  return result
}

type Page = { limit: number; offset: number }

/**
 * Every row a list read matches, from one response proved complete (`proveCompleteList`, scoped to
 * the Part for a Part's attachments or parameters). A read that fails, or a list that can't be
 * proved complete, makes the search unavailable: a row it may lack is never read as absent.
 */
async function everyRow<T extends { pk: string; model_type?: string; model_id?: string }>(
  read: (
    page: Page,
  ) => Promise<{ kind: 'found'; rows: T[]; count: number } | { kind: 'unavailable' }>,
  scope: ListScope | null = null,
) {
  const page = await rows(read({ limit: SEARCH_PAGE, offset: 0 }))
  const proof = proveCompleteList([page], scope)
  if (proof.kind !== 'complete') {
    throw new Unavailable()
  }
  return { rows: proof.rows, count: page.count }
}

function add(
  hits: Map<string, Hit>,
  part: MatchPart,
  key: MatchKeyDto,
  reason: MatchReasonDto,
  exact: boolean,
) {
  const hit = hits.get(part.pk) ?? { part, matched: [], exact: false, makers: [] }
  if (hit.matched.length < MAX_MATCHED_BY) {
    hit.matched.push({ key, reason })
  }
  hit.exact = hit.exact || exact
  hits.set(part.pk, hit)
}

/**
 * The spellings of a part number Match compares as the same, for InvenTree's exact filter: as
 * given, without whitespace, and upper case without whitespace.
 */
/** Text a search sends; longer than InvenTree's filter takes, the search can't be complete. */
function sendable(text: string) {
  if ([...text].length > MATCH_FILTER_MAX_CHARACTERS) {
    throw new Unavailable()
  }
  return text
}

function mpnSpellings(mpn: string) {
  const compact = mpn.replace(/\s+/g, '')
  // Upper-casing can lengthen text (ß becomes SS); a spelling past the filter's bound isn't asked.
  return [...new Set([mpn, compact, compact.toUpperCase()])].filter(
    (spelling) => [...spelling].length <= MATCH_FILTER_MAX_CHARACTERS,
  )
}

/** Whether a manufacturer Part's maker is the one a key names. */
function makerAgrees(
  key: Extract<MatchKeyDto, { kind: 'mpn' | 'type' }>,
  row: MatchManufacturerPart,
) {
  return key.kind === 'mpn' && key.manufacturer_pk
    ? row.manufacturer === key.manufacturer_pk
    : key.manufacturer !== undefined && companiesAgree(row.manufacturer_name, key.manufacturer)
}

/** The Parts InvenTree holds under one strong key, and how each matched. */
async function searchKey(
  reader: MatchReader,
  key: MatchKeyDto,
  hits: Map<string, Hit>,
  deadline: number,
) {
  switch (key.kind) {
    case 'mpn':
    case 'type': {
      const mpn = key.kind === 'mpn' ? key.mpn : key.type
      // InvenTree's MPN filter is exact, so each spelling Match treats as the same is asked for.
      const found: MatchManufacturerPart[] = []
      for (const spelling of mpnSpellings(mpn)) {
        const read = await everyRow((page) =>
          reader.list(
            {
              kind: 'list_manufacturer_parts',
              ...page,
              // Every maker's: one with another maker is still a possible match.
              mpn: spelling,
            },
            budgeted(deadline, clock.now()),
          ),
        )
        found.push(...read.rows.filter((row) => !found.some((seen) => seen.pk === row.pk)))
      }
      // The MPN filter is exact, so InvenTree's search, which ignores case, finds the rest.
      const compact = sendable(mpn.replace(/\s+/g, ''))
      const searched = await everyRow((page) =>
        reader.list(
          { kind: 'list_manufacturer_parts', ...page, search: compact },
          budgeted(deadline, clock.now()),
        ),
      )
      found.push(...searched.rows.filter((row) => !found.some((seen) => seen.pk === row.pk)))
      for (const row of found) {
        if (!row.MPN || mpnKey(row.MPN) !== mpnKey(mpn)) {
          continue
        }
        const agrees = makerAgrees(key, row)
        const reason =
          key.kind === 'type'
            ? 'type_and_manufacturer'
            : agrees
              ? 'mpn_and_manufacturer'
              : 'mpn_only'
        add(hits, row.part_detail, key, reason, agrees)
        hits.get(row.part_detail.pk)!.makers.push(row)
      }
      // A Part named by its type or MPN, with no manufacturer Part, is a possible match.
      const named = await everyRow((page) =>
        reader.list(
          { kind: 'search_parts', ...page, search: sendable(mpn) },
          budgeted(deadline, clock.now()),
        ),
      )
      for (const part of named.rows) {
        if (mpnKey(part.name) === mpnKey(mpn) && !hits.has(part.pk)) {
          add(hits, part, key, 'name', false)
        }
      }
      return
    }
    case 'nsn': {
      const found = await everyRow((page) =>
        reader.list(
          { kind: 'list_stock', ...page, nsn_tag: sendable(`nsn:${key.nsn}`) },
          budgeted(deadline, clock.now()),
        ),
      )
      for (const stock of found.rows) {
        const part =
          stock.part_detail ?? (await single(withinBudget(reader.part(stock.part), deadline)))
        if (part) {
          add(hits, part, key, 'nsn_stock_tag', true)
        }
      }
      return
    }
    case 'ipn': {
      const found = await everyRow((page) =>
        reader.list(
          { kind: 'search_parts', ...page, search: sendable(key.ipn) },
          budgeted(deadline, clock.now()),
        ),
      )
      for (const part of found.rows) {
        if (part.IPN && mpnKey(part.IPN) === mpnKey(key.ipn)) {
          add(hits, part, key, 'ipn', true)
        }
      }
      return
    }
    case 'sku': {
      const found = await everyRow((page) =>
        reader.list(
          {
            kind: 'list_supplier_parts',
            ...page,
            sku: sendable(key.sku),
            ...(key.supplier_pk ? { supplier: key.supplier_pk } : {}),
          },
          budgeted(deadline, clock.now()),
        ),
      )
      for (const row of found.rows) {
        if (mpnKey(row.SKU) !== mpnKey(key.sku)) {
          continue
        }
        const agrees = key.supplier_pk
          ? row.supplier === key.supplier_pk
          : key.supplier === undefined || companiesAgree(row.supplier_name, key.supplier)
        add(hits, row.part_detail, key, 'sku', agrees)
      }
      return
    }
    case 'batch_code':
      return
  }
}

/** A candidate the contract refuses, such as a stock quantity it can't hold, can't be searched. */
function requireCandidate(candidate: MatchCandidateDto) {
  try {
    validate('MatchCandidate', candidate)
  } catch {
    throw new Unavailable()
  }
}

/**
 * Pass 3's candidate, whose stock may run past the question's five: each item is still checked
 * against the contract, in question-sized chunks.
 */
function requireValidatedCandidate(candidate: MatchCandidateDto) {
  if (candidate.kind !== 'part' || candidate.stock.length <= MAX_MATCH_CANDIDATE_STOCK) {
    requireCandidate(candidate)
    return
  }
  for (let start = 0; start < candidate.stock.length; start += MAX_MATCH_CANDIDATE_STOCK) {
    requireCandidate({
      ...candidate,
      stock: candidate.stock.slice(start, start + MAX_MATCH_CANDIDATE_STOCK),
    })
  }
}

/** A single read within the search's remaining budget; past it, the search is unavailable. */
async function withinBudget<T>(read: Promise<T>, deadline: number): Promise<T> {
  let cancelTimer: (() => void) | undefined
  const expiry = new Promise<never>((_, reject) => {
    cancelTimer = clock.after(budgeted(deadline, clock.now()), () => reject(new Unavailable()))
  })
  try {
    return await Promise.race([read, expiry])
  } finally {
    cancelTimer?.()
  }
}

async function single<T>(
  read: Promise<{ kind: 'found'; value: T } | { kind: 'not_found' } | { kind: 'unavailable' }>,
) {
  const result = await read
  if (result.kind === 'unavailable') {
    throw new Unavailable()
  }
  return result.kind === 'found' ? result.value : undefined
}

/**
 * The key parameters a Part lacks: its category's mappings, and those of the category's
 * ancestors, that have no value row on the Part. Unknown when the category can't be read, its
 * ancestry is deeper than the walk, or it has more mappings than one response holds; then none
 * is listed as missing.
 */
async function missingParameters(reader: MatchReader, part: MatchPart, deadline: number) {
  if (!part.category) {
    return { known: true, missing: [] as MatchMissingDto[] }
  }
  const chain = new Set<string>()
  let next: string | null = part.category
  while (next) {
    // An ancestry deeper than the walk, or one that loops, leaves mappings unread.
    if (chain.size >= MAX_CATEGORY_DEPTH || chain.has(next)) {
      return { known: false, missing: [] }
    }
    const category: MatchRecordResult<MatchCategory> = await withinBudget(
      reader.category(next),
      deadline,
    )
    if (category.kind !== 'found') {
      return { known: false, missing: [] }
    }
    chain.add(category.value.pk)
    next = category.value.parent
  }
  const mappings = await reader.list(
    { kind: 'list_category_parameters', category: part.category },
    budgeted(deadline, clock.now()),
  )
  if (mappings.kind !== 'found') {
    return { known: false, missing: [] }
  }
  const values = await everyRow(
    (page) =>
      reader.list(
        { kind: 'list_part_parameters', part: part.pk, ...page },
        budgeted(deadline, clock.now()),
      ),
    { model: PART_PARAMETER_MODEL, id: part.pk },
  )
  const filled = new Set(
    values.rows.filter((row) => row.data.trim() !== '').map((row) => row.template),
  )
  const templates = [
    ...new Set(
      mappings.rows
        .filter((mapping) => chain.has(mapping.category))
        .map((mapping) => mapping.template),
    ),
  ].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1))
  return {
    known: true,
    missing: templates
      .filter((template) => !filled.has(template))
      .map((template): MatchMissingDto => ({ kind: 'parameter', template })),
  }
}

/**
 * What InvenTree lacks for one candidate Part, and its stock with the lot's batch codes; nothing
 * when the Part has gone since it was listed.
 */
async function candidate(
  reader: MatchReader,
  hit: Hit,
  keys: readonly MatchKeyDto[],
  supplierPk: string | undefined,
  deadline: number,
  scope: CandidateScope,
): Promise<
  { candidate: MatchPartCandidateDto; identity: PartIdentity; active: boolean } | undefined
> {
  // A Part the list named but its own read can't find is gone: never offered to add stock to.
  const part = await single(withinBudget(reader.part(hit.part.pk), deadline))
  if (!part) {
    return undefined
  }
  const gaps = detailed(scope, part.pk)
    ? await partGaps(reader, part, supplierPk, deadline)
    : undefined
  const stock = await batchStock(reader, part.pk, keys, stockCap(scope), deadline)
  const locations = detailed(scope, part.pk)
    ? { stock_locations: await stockLocations(reader, part.pk, deadline) }
    : {}
  return {
    candidate: {
      kind: 'part',
      part: {
        pk: part.pk,
        name: part.name,
        ...(part.IPN ? { ipn: part.IPN } : {}),
        has_image: part.has_image,
      },
      verdict: stock.length ? 'duplicate' : hit.exact ? 'exact' : 'possible',
      matched_by: hit.matched,
      missing: gaps?.missing ?? [],
      parameters_known: gaps?.parameters_known ?? false,
      ...(part.purchaseable ? {} : { company_parts_apply: false as const }),
      stock,
      ...locations,
    },
    identity: partIdentity(
      part.pk,
      [...hit.makers, ...(gaps?.companyParts?.makers.rows ?? [])],
      gaps?.companyParts?.makers.count,
    ),
    active: part.active,
  }
}

/** What InvenTree lacks for a Part: a datasheet, its image, maker and supplier Parts, key parameters. */
async function partGaps(
  reader: MatchReader,
  part: MatchPartDetail,
  supplierPk: string | undefined,
  deadline: number,
) {
  const missing: MatchMissingDto[] = []
  const attachments = await everyRow(
    (page) =>
      reader.list(
        { kind: 'list_part_attachments', part: part.pk, ...page },
        budgeted(deadline, clock.now()),
      ),
    { model: PART_ATTACHMENT_MODEL, id: part.pk },
  )
  if (!attachments.rows.some(isDatasheetAttachment)) {
    missing.push({ kind: 'datasheet' })
  }
  if (!part.has_image) {
    missing.push({ kind: 'part_image' })
  }
  // InvenTree refuses these lists for a Part that isn't purchaseable (`limit_choices_to`,
  // company/models.py), so asking would fail the whole Match.
  const companyParts = part.purchaseable
    ? await missingCompanyParts(reader, part.pk, supplierPk, deadline)
    : undefined
  missing.push(...(companyParts?.missing ?? []))
  const parameters = await missingParameters(reader, part, deadline)
  missing.push(...parameters.missing)
  return { missing, parameters_known: parameters.known, companyParts }
}

/** The company parts a purchaseable Part lacks, with the manufacturer Parts it lists. */
async function missingCompanyParts(
  reader: MatchReader,
  part: string,
  supplierPk: string | undefined,
  deadline: number,
) {
  const missing: MatchMissingDto[] = []
  const makers = await rows(
    reader.list(
      { kind: 'list_manufacturer_parts', part, limit: SEARCH_PAGE, offset: 0 },
      budgeted(deadline, clock.now()),
    ),
  )
  if (!makers.count) {
    missing.push({ kind: 'manufacturer_part' })
  }
  if (supplierPk) {
    const supplier = await rows(
      reader.list(
        { kind: 'list_supplier_parts', part, supplier: supplierPk, limit: 1, offset: 0 },
        budgeted(deadline, clock.now()),
      ),
    )
    if (!supplier.count) {
      missing.push({ kind: 'supplier_part' })
    }
  }
  return { missing, makers }
}

/** The Part's stock with the lot's batch codes, read in full, up to `stockLimit` items. */
async function batchStock(
  reader: MatchReader,
  partPk: string,
  keys: readonly MatchKeyDto[],
  stockLimit: number,
  deadline: number,
) {
  const stock: MatchPartCandidateDto['stock'] = []
  for (const key of keys) {
    if (key.kind !== 'batch_code' || stock.length >= stockLimit) {
      continue
    }
    // Read in full, so a short page can't hide stock with the batch code.
    const found = await everyRow((page) =>
      reader.list(
        { kind: 'list_stock', part: partPk, batch: sendable(key.batch_code), ...page },
        budgeted(deadline, clock.now()),
      ),
    )
    for (const row of found.rows) {
      if (row.batch && stock.length < stockLimit && !stock.some((item) => item.pk === row.pk)) {
        stock.push({
          pk: row.pk,
          batch: row.batch,
          quantity: row.quantity,
        })
      }
    }
  }
  return stock
}

/**
 * The distinct locations of the Part's stock, from its first page: where Review proposes a lot
 * adding stock to it goes. One page is enough to propose from; it never decides a verdict.
 */
async function stockLocations(reader: MatchReader, partPk: string, deadline: number) {
  const page = await rows(
    reader.list(
      { kind: 'list_stock', part: partPk, limit: SEARCH_PAGE, offset: 0 },
      budgeted(deadline, clock.now()),
    ),
  )
  const locations: { pk: string }[] = []
  for (const row of page.rows) {
    if (row.location && !locations.some((item) => item.pk === row.location)) {
      locations.push({ pk: row.location })
    }
    if (locations.length === MAX_MATCH_STOCK_LOCATIONS) {
      break
    }
  }
  return locations
}

/** The supplier the batch names, which a candidate should have a supplier Part for. */
function batchSupplierPk(snapshot: CaptureSnapshotDto) {
  const latest = snapshot.context
    .filter((record) => record.subject_id === null)
    .sort((a, b) => (BigInt(a.version) < BigInt(b.version) ? 1 : -1))[0]
  const supplier = latest?.value.supplier
  return supplier?.mode === 'set' ? supplier.value.pk : undefined
}

/** Match notes of the identity searched (Examine's, then Research's), quoted in the question. */
async function identityNotes(pool: Pool, request: MatchRequest): Promise<MatchQuestionNoteDto[]> {
  const proposals = await transaction(pool, (client) => identityProposals(client, request.identity))
  const notes: MatchQuestionNoteDto[] = (proposals.base?.match_notes ?? []).map((note) => ({
    stage: 'examine',
    kind: note.kind,
    text: note.text,
  }))
  for (const research of [...proposals.amendments, ...proposals.notes]) {
    for (const note of research.value.match_notes ?? []) {
      notes.push({ stage: 'research', kind: note.kind, text: note.text })
    }
  }
  return notes.slice(0, 32)
}

/** The hit's status as the operator may see it: the run and its stock only when readable. */
export async function contributionHitOf(
  approvals: readonly ContributionApproval[],
  reader: MatchReader | undefined,
): Promise<MatchContributionHitDto | undefined> {
  if (!approvals.length) {
    return undefined
  }
  const readable = approvals.find((approval) => approval.readable === true)
  if (!readable) {
    return { readable: false }
  }
  if (readable.confirmedStock.length) {
    if (!reader) {
      return {
        readable: true,
        run_id: readable.runId,
        batch_id: readable.batchId,
        stock: 'unavailable',
      }
    }
    const stock = await reader.stock(readable.confirmedStock[0])
    const state =
      stock.kind === 'found' ? 'created' : stock.kind === 'not_found' ? 'deleted' : 'unavailable'
    return { readable: true, run_id: readable.runId, batch_id: readable.batchId, stock: state }
  }
  return {
    readable: true,
    run_id: readable.runId,
    batch_id: readable.batchId,
    stock: readable.uncertain ? 'uncertain' : 'not_created',
  }
}

async function contributionHit(
  pool: Pool,
  config: ProcessingConfig,
  reader: MatchReader | undefined,
  lotId: string,
): Promise<MatchContributionHitDto | undefined> {
  const approvals = await transaction(pool, (client) =>
    contributionApprovals(client, config, lotId),
  )
  return contributionHitOf(approvals, reader)
}

/** What a search found in InvenTree and the other batches. */
interface Candidates {
  candidates: MatchCandidateDto[]
  identities: PartIdentity[]
  /** The Parts among them that InvenTree marks as inactive. */
  inactive: string[]
}

/**
 * The InvenTree Parts a request's strong keys find, each with what it lacks and its stock with
 * the lot's batch codes, then the other batches' competing lots. A question keeps five Parts with
 * five stock items each; pass 3 keeps them all. Any failed read, or the budget running out,
 * makes the whole search unavailable rather than partial.
 */
export async function remoteCandidates(
  pool: Pool,
  config: ProcessingConfig,
  reader: MatchReader,
  request: MatchRequest,
  deadline: number,
  scope: CandidateScope = QUESTION_SCOPE,
): Promise<Candidates | 'unavailable'> {
  try {
    const hits = new Map<string, Hit>()
    for (const key of searchedKeys(request.keys)) {
      await searchKey(reader, key, hits, deadline)
    }
    const snapshot = await transaction(
      pool,
      async (client) => (await captureInTransaction(client, config, request.batch_id)).snapshot,
    )
    const supplierPk = batchSupplierPk(snapshot)
    const ranked = [...hits.values()].sort((a, b) => Number(b.exact) - Number(a.exact))
    // The cap applies to Parts that still exist: one gone since it was listed makes room for
    // the next, so a live match is never dropped behind gone ones.
    const candidates: MatchCandidateDto[] = []
    const identities: PartIdentity[] = []
    const inactive: string[] = []
    const limit = partCap(scope)
    for (const hit of ranked) {
      if (candidates.length >= limit) {
        break
      }
      const found = await candidate(reader, hit, request.keys, supplierPk, deadline, scope)
      if (found) {
        candidates.push(found.candidate)
        identities.push(found.identity)
        if (!found.active) {
          inactive.push(found.candidate.part.pk)
        }
      }
    }
    const lots = await transaction(pool, (client) => competingLots(client, config, request))
    if (lots === 'incomplete') {
      throw new Unavailable()
    }
    for (const lot of lots) {
      if (candidates.length >= limit) {
        break
      }
      candidates.push({
        kind: 'lot',
        batch_id: lot.batchId,
        batch_title: lot.batchTitle,
        lot_id: lot.lotId,
        lot_label: lot.lotLabel,
        matched_by: lot.matched,
      })
    }
    // Whatever InvenTree sent must fit the contract before it is stored in a question.
    for (const found of candidates) {
      if (scope.kind === 'question') {
        requireCandidate(found)
      } else {
        requireValidatedCandidate(found)
      }
    }
    return { candidates, identities, inactive }
  } catch (error) {
    if (error instanceof Unavailable) {
      return 'unavailable'
    }
    throw error
  }
}

/** What the chosen Part lists, or nothing when it can't be read: the choice stands without it. */
async function chosenIdentity(reader: MatchReader, partPk: string, deadline: number) {
  try {
    const read = await rows(
      reader.list(
        { kind: 'list_manufacturer_parts', part: partPk, limit: SEARCH_PAGE, offset: 0 },
        budgeted(deadline, clock.now()),
      ),
    )
    return [partIdentity(partPk, read.rows, read.count)]
  } catch (error) {
    if (error instanceof Unavailable) {
      return []
    }
    throw error
  }
}

const capturePart = (
  { pk, name, IPN, has_image }: MatchPart,
  state: 'active' | 'inactive',
): CapturePart => ({ pk, name, ...(IPN ? { ipn: IPN } : {}), has_image, state })

/** A chosen Part's own read, in the target context the request is for. */
function chosenRead(reader: MatchReader | undefined, config: ProcessingConfig, pk: string) {
  return reader?.targetContextId === config.targetContextId ? reader.part(pk) : undefined
}

/**
 * The Part the lot is on in Capture, as the search found it or else by its own read, so a question
 * can offer it. Undefined for a lot on a draft or on none.
 */
async function partOnCapture(
  pool: Pool,
  config: ProcessingConfig,
  reader: MatchReader | undefined,
  request: MatchRequest,
  { candidates, inactive }: Candidates,
  deadline: number,
): Promise<{ part: CapturePart; identities: PartIdentity[] } | 'unavailable' | undefined> {
  const { snapshot } = await transaction(pool, (client) =>
    captureInTransaction(client, config, request.batch_id),
  )
  const lot = snapshot.lots.find(({ id }) => id === request.lot_id)
  const pk = selectedPartPk(snapshot, lot, config.targetContextId)
  if (!pk) {
    return undefined
  }
  for (const candidate of candidates) {
    if (candidate.kind === 'part' && candidate.part.pk === pk) {
      const state = inactive.includes(pk) ? 'inactive' : 'active'
      return { part: { ...candidate.part, state }, identities: [] }
    }
  }
  const read = await chosenRead(reader, config, pk)
  if (read?.kind === 'not_found') {
    const label = snapshot.observations.find((item) => item.model === 'part' && item.pk === pk)
    const name = label?.label ?? `Part ${pk}`
    return { part: { pk, name, has_image: false, state: 'gone' }, identities: [] }
  }
  if (read?.kind !== 'found' || read.value.pk !== pk) {
    return 'unavailable'
  }
  return {
    part: capturePart(read.value, read.value.active ? 'active' : 'inactive'),
    identities: await chosenIdentity(reader!, pk, deadline),
  }
}

/**
 * Runs one request's reads, outside any transaction: the import reference in this app's retained
 * approvals first, then, for a searchable identity, InvenTree by each strong key and the other
 * batches' lots. A failed InvenTree read makes the whole result unavailable.
 */
export function matchSearch(
  pool: Pool,
  config: ProcessingConfig,
  reader: MatchReader | undefined,
  budgetMs = MATCH_SEARCH_BUDGET_MS,
) {
  return async (request: MatchRequest): Promise<MatchResult> => {
    const base: Omit<MatchResult, 'searched' | 'candidates' | 'verdict'> = {
      schema_version: 'bench-intake-match-result/1' as const,
      lot_id: request.lot_id,
      generation: request.generation,
      target_context_id: config.targetContextId,
      keys: request.keys,
      notes: await identityNotes(pool, request),
    }
    const contribution = await contributionHit(pool, config, reader, request.lot_id)
    if (contribution) {
      return {
        ...base,
        searched: 'local_only',
        candidates: [],
        contribution,
        verdict: 'duplicate',
      }
    }
    if (request.chosen_part_pk) {
      const part = await chosenRead(reader, config, request.chosen_part_pk)
      if (part?.kind === 'found' && part.value.pk === request.chosen_part_pk) {
        base.chosenPartImage = { pk: part.value.pk, present: part.value.has_image }
        base.capture_part = capturePart(part.value, part.value.active ? 'active' : 'inactive')
        base.part_identities = await chosenIdentity(reader!, part.value.pk, clock.now() + budgetMs)
        if (request.reason === 'operator_choice') {
          return {
            ...base,
            searched: 'remote',
            candidates: [],
            verdict: 'none',
          }
        }
      } else if (part?.kind !== 'not_found') {
        return { ...base, searched: 'unavailable', candidates: [], verdict: 'none' }
      }
      // One that is gone is searched for as any lot is, so the question has what was found.
    }
    const deadline = clock.now() + budgetMs
    const unavailable = {
      ...base,
      searched: 'unavailable' as const,
      candidates: [],
      verdict: 'none' as const,
    }
    const strong = searchable(request.keys)
    if (strong && !reader) {
      return unavailable
    }
    const found = strong
      ? await remoteCandidates(pool, config, reader!, request, deadline)
      : { candidates: [], identities: [], inactive: [] }
    if (found === 'unavailable') {
      return unavailable
    }
    const { candidates } = found
    const own = base.capture_part
      ? undefined
      : await partOnCapture(pool, config, reader, request, found, deadline)
    if (own === 'unavailable') {
      return unavailable
    }
    const identities = [
      ...found.identities,
      ...(base.part_identities ?? []),
      ...(own?.identities ?? []),
    ]
    return {
      ...base,
      searched: strong ? 'remote' : 'local_only',
      candidates,
      ...(own ? { capture_part: own.part } : {}),
      ...(identities.length || strong ? { part_identities: distinctIdentities(identities) } : {}),
      verdict: verdictOf(candidates, undefined),
    }
  }
}

/** One entry for each Part: the first, which is what the search itself read. */
function distinctIdentities(identities: readonly PartIdentity[]) {
  return identities.filter(
    (item, at) => identities.findIndex((other) => other.part_pk === item.part_pk) === at,
  )
}
