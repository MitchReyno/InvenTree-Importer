import type { PoolClient } from 'pg'
import { DecodeError, canonicalRecord, strictJson } from '@invimport/contracts/json'
import {
  validate,
  type MatchBindingDto,
  type MatchIdentityDto,
  type MatchKeyDto,
  type MatchOutcomeDto,
} from '@invimport/contracts'
import { sha256 } from '#/db/authority.ts'
import { identityContent, identityProposals, searchKeysOf } from './identity.service.ts'
import { distinctKeys } from './keys.ts'
import type { processingMatches } from './schema.ts'
import {
  insertSearch,
  selectKeysDigest,
  selectRequestBytes,
  selectRequestOf,
} from './searches.repository.ts'
import {
  lockMatchRow,
  selectBinding,
  selectMatch,
  updateMatchBinding,
  upsertMatchSearching,
} from './match.repository.ts'
import {
  selectCurrentOutcome,
  selectLatestOutcome,
  selectRevisionGeneration,
} from './outcomes.repository.ts'
import { tellSearchRequested } from '#/processing/identity-notices.service.ts'
import { droppedBy, tellStaleAmendments } from './stale-amendments.service.ts'

/**
 * Why a search was requested: Check again is the operator's, an amendment or a match note
 * Research's, and the rest follow identity changes.
 */
export type MatchRequestReason =
  | 'examine'
  | 'operator'
  | 'check_again'
  | 'start'
  | 'amendment'
  | 'note'
  /** An amendment's question, opened at a generation that searched nothing. */
  | 'amendment_question'
  /** The operator set their lot's Part to an existing one: decided at once, searching nothing. */
  | 'operator_choice'

const REQUEST_REASONS: readonly string[] = [
  'examine',
  'operator',
  'check_again',
  'start',
  'amendment',
  'note',
  'amendment_question',
  'operator_choice',
]

/** A committed search request: the identity and keys searched, sealed with the request. */
export interface MatchRequest {
  schema_version: 'bench-intake-match-request/1'
  batch_id: string
  lot_id: string
  generation: string
  identity: MatchIdentityDto
  keys: MatchKeyDto[]
  /** The identity's own keys, beside an identity with match notes, whose keys `keys` adds. */
  core_keys?: MatchKeyDto[]
  /** The operator's own identifiers, when their revision was made with Research's amendments in it. */
  operator_keys?: MatchKeyDto[]
  reason: MatchRequestReason
  chosen_part_pk?: string
}

export type MatchRow = typeof processingMatches.$inferSelect

/** A lot's first search request. */
const FIRST_SEARCH_GENERATION = 1

/** An identity without its match notes, which add keys to a search but don't say what the lot is. */
function coreOf(identity: MatchIdentityDto): MatchIdentityDto {
  const { notes: _notes, ...core } = identity
  return core
}

async function contentOf(
  client: PoolClient,
  identity: MatchIdentityDto,
  coreKeys: readonly MatchKeyDto[],
) {
  const core = coreOf(identity)
  return identityContent(core, await identityProposals(client, core), coreKeys)
}

/** The digest of what an identity says, which its revision counts. */
async function contentDigest(
  client: PoolClient,
  identity: MatchIdentityDto,
  coreKeys: readonly MatchKeyDto[],
) {
  return sha256(Buffer.from(await contentOf(client, identity, coreKeys)))
}

/**
 * What the lot's identity said at a revision (`identityContent`), from the search at a generation
 * or the last one an outcome settled under it; none when no outcome did.
 */
export async function identityContentAt(
  client: PoolClient,
  lotId: string,
  revision: bigint,
  generation?: bigint,
) {
  const at =
    generation?.toString() ??
    (await selectRevisionGeneration(client, lotId, revision)).rows[0]?.generation
  const found = at ? (await selectRequestBytes(client, lotId, at)).rows[0] : undefined
  if (!found) {
    return undefined
  }
  const request = decodeRequest(found.request_bytes)
  return contentOf(client, request.identity, request.core_keys ?? request.keys)
}

/** What a search request names the lot by: its identity, and the keys with and without its notes. */
type Searched = {
  identity: MatchIdentityDto
  keys: readonly MatchKeyDto[]
  coreKeys?: readonly MatchKeyDto[] | undefined
}

/**
 * The identity and keys a request is committed with. Research's match notes stand while the
 * identity says the same under the same binding, whoever asks: a new revision or binding is
 * searched by its core alone, the notes' keys left out.
 */
async function withStandingNotes(
  client: PoolClient,
  existing: MatchRow | undefined,
  identityRevision: bigint,
  { identity, keys, coreKeys = keys }: Searched,
) {
  const known = existing ? (decodeIdentity(existing).notes ?? []) : []
  if (!existing || !(identity.notes?.length || known.length)) {
    return { identity, keys }
  }
  const stand =
    identityRevision === existing.identityRevision &&
    sameBinding(existing.binding, await currentBinding(client, existing.lotId))
  if (!stand) {
    return { identity: coreOf(identity), keys: coreKeys }
  }
  if (identity.notes?.length) {
    return { identity, keys }
  }
  const noted = { ...identity, notes: known }
  return { identity: noted, keys: (await searchKeysOf(client, noted, coreKeys)).keys }
}

/** The keys a search request for this identity would search with (`withStandingNotes`). */
export async function keysToSearch(client: PoolClient, lotId: string, input: Searched) {
  const row = await readMatch(client, lotId)
  const digest = await contentDigest(client, input.identity, input.coreKeys ?? input.keys)
  return (await withStandingNotes(client, row, nextIdentityRevision(row, digest), input)).keys
}

/** Whether a search request for this identity would advance the lot's identity revision. */
export async function movesIdentity(
  client: PoolClient,
  lotId: string,
  input: Pick<SearchInput, 'identity' | 'keys' | 'coreKeys'>,
) {
  const row = await readMatch(client, lotId)
  const digest = await contentDigest(client, input.identity, input.coreKeys ?? input.keys)
  return nextIdentityRevision(row, digest) !== row?.identityRevision
}

/** What a search request is for. */
export interface SearchInput {
  batchId: string
  lotId: string
  identity: MatchIdentityDto
  keys: readonly MatchKeyDto[]
  /**
   * The keys the identity's core gives, its match notes' left out: what an outcome is pinned
   * to. The same as `keys` for an identity with no notes.
   */
  coreKeys?: readonly MatchKeyDto[] | undefined
  /** The operator's own, for a new revision of theirs that keeps Research's amendments. */
  operatorKeys?: readonly MatchKeyDto[] | undefined
  reason: MatchRequestReason
  chosenPartPk?: string
  /** The job whose own identity work this applies: its session is told by that work's settlement. */
  asker?: string
}

/**
 * Commits a search request for the lot: the next search generation, the identity it is for and
 * the keys to search with. The lot's identity revision advances when what the identity says changes.
 * A stale amendment the new identity leaves out is told to the sessions that may propose the next.
 * The search itself runs after commit, in the API process; until it settles, no answer, claim or
 * queueing acts on the lot's earlier result. Caller holds the capture lock and, when queueing
 * follows, the media locks; this takes the lot's Match row.
 */
export async function requestSearch(client: PoolClient, input: SearchInput) {
  if (input.identity.notes?.length && !input.coreKeys) {
    throw new Error('match_core_keys_required')
  }
  const existing = await lockMatch(client, input.lotId)
  const coreKeys = input.coreKeys ?? input.keys
  const digest = await contentDigest(client, input.identity, coreKeys)
  const identityRevision = nextIdentityRevision(existing, digest)
  input = { ...input, ...(await withStandingNotes(client, existing, identityRevision, input)) }
  const identity = Buffer.from(canonicalRecord(input.identity))
  // A new lot's stages wait for its first search; a known lot keeps its waits and state until
  // the new search settles, since claims and answers already wait for a pending search.
  const rows = await upsertMatchSearching(
    client,
    input.lotId,
    input.batchId,
    identity,
    identityRevision.toString(),
    digest,
    FIRST_SEARCH_GENERATION,
    'searching',
    ['research', 'images'],
  )
  const generation = rows.rows[0].generation
  // Rechecks retain a chosen Part only while Capture still has the lot on it. Photos that leave or
  // come back change the binding, and not that.
  let chosenPartPk = input.chosenPartPk
  if (!chosenPartPk && input.identity.kind === 'operator' && existing?.binding.part_pk) {
    const outcome = await currentOutcome(client, existing)
    const binding = await currentBinding(client, input.lotId)
    if (
      outcome?.targetPartPk === existing.binding.part_pk &&
      binding.part_pk === existing.binding.part_pk &&
      binding.part_subject_id === existing.binding.part_subject_id
    ) {
      const origin = await selectRequestBytes(client, input.lotId, outcome.generation.toString())
      if (
        origin.rows[0] &&
        decodeRequest(origin.rows[0].request_bytes).reason === 'operator_choice'
      ) {
        chosenPartPk = outcome.targetPartPk
      }
    }
  }
  const request: MatchRequest = {
    schema_version: 'bench-intake-match-request/1',
    batch_id: input.batchId,
    lot_id: input.lotId,
    generation,
    identity: input.identity,
    keys: [...input.keys],
    ...(input.identity.notes?.length ? { core_keys: [...coreKeys] } : {}),
    ...(input.operatorKeys ? { operator_keys: [...input.operatorKeys] } : {}),
    reason: input.reason,
    ...(chosenPartPk ? { chosen_part_pk: chosenPartPk } : {}),
  }
  const bytes = Buffer.from(canonicalRecord(request))
  await insertSearch(client, {
    lotId: input.lotId,
    generation: BigInt(generation),
    batchId: input.batchId,
    requestBytes: bytes,
    requestDigest: sha256(bytes),
    keysDigest: keysDigest(coreKeys),
  })
  if (existing) {
    const dropped = await droppedBy(client, decodeIdentity(existing), input.identity)
    await tellStaleAmendments(
      client,
      {
        batchId: input.batchId,
        lotId: input.lotId,
        from: existing.identityRevision,
        to: identityRevision,
      },
      dropped,
    )
  }
  await tellSearchRequested(client, input.lotId, existing, input.asker)
  return { generation, request, identityRevision }
}

/**
 * The operator's identifiers alone, as this revision of their identity was searched before
 * Research's amendments and notes joined it: a revision that kept earlier notes was never searched
 * without them, so its request says which keys were its own. Capture no longer has them once a decision puts the
 * lot on an existing Part.
 */
export async function operatorKeysOf(
  client: PoolClient,
  lotId: string,
  identity: MatchIdentityDto,
): Promise<MatchKeyDto[]> {
  if (identity.kind !== 'operator') {
    return []
  }
  const { kind, revision } = identity
  const rows = await selectRequestOf(client, lotId, { kind, revision })
  if (!rows.rows[0]) {
    return []
  }
  const request = decodeRequest(rows.rows[0].request_bytes)
  return request.operator_keys ?? request.core_keys ?? request.keys
}

/**
 * Whether this revision of the operator's identity was made from these identifiers of theirs,
 * whatever Research has merged into it since. One they took back may be an amendment's key too.
 */
export async function madeFromOperatorKeys(
  client: PoolClient,
  lotId: string,
  identity: MatchIdentityDto,
  keys: readonly MatchKeyDto[],
) {
  const held = await operatorKeysOf(client, lotId, identity)
  return keysDigest(distinctKeys(held)).equals(keysDigest(distinctKeys(keys)))
}

/** A key set as an outcome is pinned to it: whatever the order the keys were derived in. */
export function keysDigest(keys: readonly MatchKeyDto[]) {
  const sorted = keys.map((key) => canonicalRecord(key)).sort()
  return sha256(Buffer.from(canonicalRecord(sorted)))
}

/** The core key digest of the lot's request at a generation; none before migration 0051. */
export async function requestKeysDigest(client: PoolClient, lotId: string, generation: bigint) {
  const rows = await selectKeysDigest(client, lotId, generation.toString())
  return rows.rows[0]?.keys_digest ?? undefined
}

/**
 * Whether an outcome is in force for the lot's identity now: decided for its current identity
 * revision and the key set its latest settled search had. One that isn't makes the lot wait for a
 * fresh search, and is never carried to another identity.
 */
export async function outcomePinned(
  client: PoolClient,
  row: MatchRow,
  outcome: { identityRevision: bigint | null; keysDigest: Buffer | null },
  generation: bigint = row.settledGeneration,
) {
  if (outcome.identityRevision !== row.identityRevision || !outcome.keysDigest) {
    return false
  }
  const digest = await requestKeysDigest(client, row.lotId, generation)
  return digest !== undefined && digest.equals(outcome.keysDigest)
}

/** The lot's identity revision once its identity says what this digest is of. */
export function nextIdentityRevision(row: MatchRow | undefined, digest: Buffer) {
  if (!row) {
    return 1n
  }
  const same = row.identityContentDigest?.equals(digest) === true
  return same ? row.identityRevision : row.identityRevision + 1n
}

/** The lot's Match row, locked for a decision; none for a lot Match hasn't seen. */
export async function lockMatch(client: PoolClient, lotId: string): Promise<MatchRow | undefined> {
  const rows = await lockMatchRow(client, lotId)
  return rows[0]
}

/** The lot's Match row as read, for gates that decide without changing it. */
export async function readMatch(client: PoolClient, lotId: string): Promise<MatchRow | undefined> {
  const rows = await selectMatch(client, lotId)
  return rows[0]
}

/** Whether a search was requested after the latest one that settled. */
export function searchPending(row: MatchRow) {
  return row.searchGeneration > row.settledGeneration
}

/** A retained request, checked field by field; the bytes it was committed with are the authority. */
export function decodeRequest(bytes: Buffer): MatchRequest {
  const value = strictJson(bytes.toString('utf8')) as Partial<MatchRequest> | null
  if (
    !value ||
    typeof value !== 'object' ||
    value.schema_version !== 'bench-intake-match-request/1' ||
    typeof value.batch_id !== 'string' ||
    typeof value.lot_id !== 'string' ||
    typeof value.generation !== 'string' ||
    !Array.isArray(value.keys) ||
    !(value.core_keys === undefined || Array.isArray(value.core_keys)) ||
    !(value.operator_keys === undefined || Array.isArray(value.operator_keys)) ||
    typeof value.reason !== 'string' ||
    !REQUEST_REASONS.includes(value.reason)
  ) {
    throw new DecodeError('match_request_corrupt')
  }
  validate('MatchIdentity', value.identity)
  for (const key of [...value.keys, ...(value.core_keys ?? []), ...(value.operator_keys ?? [])]) {
    validate('MatchKey', key)
  }
  return value as MatchRequest
}

export function decodeIdentity(row: MatchRow): MatchIdentityDto {
  const value: unknown = strictJson(row.identityBytes.toString('utf8'))
  validate('MatchIdentity', value)
  return value as MatchIdentityDto
}

/** The lot's current outcome, verified against its digest; none before the first or while asking. */
export async function currentOutcome(client: PoolClient, row: MatchRow) {
  if (row.outcomeRevision === 0n) {
    return undefined
  }
  const rows = await selectCurrentOutcome(client, row.lotId, row.outcomeRevision)
  // Opening a question advances the revision without an outcome, so a lot with an open question
  // has none until it is answered.
  const latest = rows[0]
  if (!latest) {
    return undefined
  }
  if (!sha256(latest.outcomeBytes).equals(latest.outcomeDigest)) {
    throw new DecodeError('match_outcome_corrupt')
  }
  const value: unknown = strictJson(latest.outcomeBytes.toString('utf8'))
  validate('MatchOutcome', value)
  return {
    outcome: value as MatchOutcomeDto,
    revision: latest.revision,
    generation: latest.generation,
    targetPartPk: latest.targetPartPk,
    covered: latest.coveredBytes.toString('utf8'),
    questionId: latest.questionId,
    recordedAt: latest.recordedAt,
    identityRevision: latest.identityRevision,
    keysDigest: latest.keysDigest,
  }
}

/**
 * The lot's outcome, if it was decided for the identity and keys of its latest search request: the
 * only one that stands, as none is carried to another identity.
 */
export async function standingOutcome(client: PoolClient, row: MatchRow) {
  const outcome = await currentOutcome(client, row)
  return outcome && (await outcomePinned(client, row, outcome, row.searchGeneration))
    ? outcome
    : undefined
}

/** The lot's latest recorded outcome, in force or not; none before the first. */
export async function latestOutcome(client: PoolClient, lotId: string) {
  const rows = await selectLatestOutcome(client, lotId)
  const latest = rows[0]
  if (!latest) {
    return undefined
  }
  if (!sha256(latest.outcomeBytes).equals(latest.outcomeDigest)) {
    throw new DecodeError('match_outcome_corrupt')
  }
  const value: unknown = strictJson(latest.outcomeBytes.toString('utf8'))
  validate('MatchOutcome', value)
  return {
    outcome: value as MatchOutcomeDto,
    covered: latest.coveredBytes.toString('utf8'),
    targetPartPk: latest.targetPartPk,
    generation: latest.generation,
    identityRevision: latest.identityRevision,
    keysDigest: latest.keysDigest,
  }
}

/** The lot's Capture binding now, as Match and stage attempts record it. */
export async function currentBinding(client: PoolClient, lotId: string): Promise<MatchBindingDto> {
  const rows = await selectBinding(client, lotId)
  return (
    rows.rows[0]?.binding ?? { part_subject_id: null, part_pk: null, operator: false, draft: null }
  )
}

/**
 * Whether two bindings name the same Part subject, InvenTree Part, origin and identifiers. An
 * Examine lot on its own confirmed draft, while the draft keeps the identifiers it confirmed, is
 * bound as one with no Part (`processing_match_binding`), so confirming it compares equal here.
 */
export function sameBinding(a: MatchBindingDto | undefined, b: MatchBindingDto | undefined) {
  return (
    a !== undefined &&
    b !== undefined &&
    a.part_subject_id === b.part_subject_id &&
    a.part_pk === b.part_pk &&
    a.operator === b.operator &&
    a.draft === b.draft
  )
}

/** Records the lot's Capture binding now as Match's, after a decision of Match's own bound it. */
export async function adoptBinding(client: PoolClient, lotId: string) {
  await updateMatchBinding(client, lotId)
}
