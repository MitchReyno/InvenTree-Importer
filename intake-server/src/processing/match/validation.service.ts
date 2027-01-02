import type { Pool, PoolClient } from 'pg'
import { DecodeError, strictJson } from '@invimport/contracts/json'
import { targetAgrees } from '@invimport/contracts'
import type {
  DecidedTarget,
  MatchCandidateDto,
  MatchContributionHitDto,
  MatchOutcomeDto,
  ResolvedTarget,
} from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import type { MatchReader } from '#/inventory/match-reads.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { searchable } from './keys.ts'
import { contributionApprovals, type ContributionApproval } from './local-reads.service.ts'
import { identityPartsCurrent, identityWorkPending } from './modes.service.ts'
import {
  acceptedInactive,
  decidedTarget,
  operatorsChoice,
  outcomeTarget,
  type MatchResult,
} from './outcome.ts'
import { answeredQuestion } from './stored-question.ts'
import { decodeMatchResult } from './stored-result.ts'
import { contributionHitOf, remoteCandidates } from './search.service.ts'
import {
  currentBinding,
  currentOutcome,
  decodeIdentity,
  decodeRequest,
  lockMatch,
  outcomePinned,
  sameBinding,
  searchPending,
  type MatchRequest,
  type MatchRow,
} from './state.service.ts'
import { selectSearch } from './searches.repository.ts'

/** The Match state a lot's validation was built from, which approval checks is still the lot's. */
export interface ValidationPin {
  generation: bigint
  identityRevision: bigint
  outcomeRevision: bigint
  keysDigest: Buffer
}

/** A Part the lot's outcome covered, with its stock with the lot's batch code. */
interface CoveredPart {
  /** Each stock item's quantity when the decided search recorded it. */
  stock: Map<string, string | undefined>
}

/** What pass 3 measures a lot against: its settled outcome and the search it was decided from. */
export interface ValidationStanding {
  lotId: string
  pin: ValidationPin
  /** The latest settled request: the lot's final identifiers and import reference. */
  request: MatchRequest
  outcome: MatchOutcomeDto
  /** The InvenTree Part add stock or fill what's missing targets. */
  targetPartPk: string | null
  covered: Map<string, CoveredPart>
  /** What the outcome decided for the lot's target, which its stock's Part agrees with. */
  decided: DecidedTarget
  /** The Part an earlier round made for the lot's draft, which its stock goes to. */
  madePartPk: string | null
  /** The outcome is the operator's choice of their lot's existing Part, decided with no search. */
  chosen?: boolean
  /** The operator chose the target over what a search found, which a repeat search can't find. */
  own?: boolean
  /** Whether the operator took the target as inactive (`acceptedInactive`). */
  inactiveAccepted?: boolean
}

/** Why pass 3 can't run for a lot: it is blocked without searching, and Match is left as it is. */
export interface ValidationRefusal {
  code:
    | 'match_not_searched'
    | 'match_question_open'
    | 'match_search_pending'
    | 'match_identity_work_pending'
    | 'match_identity_stale'
    | 'match_outcome_unsettled'
    | 'match_already_imported'
    | 'match_target_disagrees'
    | 'match_binding_changed'
  message: string
}

/**
 * Whether the proposals that say what the lot is (Examine's base and Research's amendments, not
 * its noted proposals) are still current: none stale, and none resting on evidence Capture has
 * moved on from, by the rule the stage claim uses. An operator's identity rests on none. Match's
 * pins can still read as the lot's when they aren't, until Examine publishes again. A read only.
 */
export async function matchIdentityCurrent(client: PoolClient, row: MatchRow) {
  return identityPartsCurrent(client, decodeIdentity(row))
}

/** Why a lot's resolved target disagrees with its outcome, as the operator can put it right. */
export function targetDisagreement(decided: DecidedTarget, resolved: ResolvedTarget) {
  if (decided.kind === 'new_part' && resolved.kind === 'prior') {
    return `An earlier run created this lot’s draft as InvenTree Part ${resolved.pk}, which its New Part decision declined. Give the lot a draft of its own in Review before preparing.`
  }
  return 'This lot’s Part in Capture isn’t the target its Match outcome decided. Decide again in the Match step, or set the Part back.'
}

/** Whether the lot has an open match question. */
function questionOpen(row: MatchRow) {
  return row.state === 'question' || row.questionId !== null
}

function refusal(code: ValidationRefusal['code'], message: string): { refusal: ValidationRefusal } {
  return { refusal: { code, message } }
}

/** The Parts and stock a decision covered, from its covered text and the search it was made on. */
function coveredParts(covered: string, decided: Pick<MatchResult, 'candidates'> | undefined) {
  const parts = new Map<string, CoveredPart>()
  const items = strictJson(covered)
  if (!Array.isArray(items)) {
    throw new DecodeError('match_outcome_corrupt')
  }
  for (const item of items) {
    if (typeof item !== 'string' || !item.startsWith('part:')) {
      continue
    }
    const [, pk, stock] = item.split(':')
    const quantities = new Map<string, string | undefined>()
    for (const stockPk of stock ? stock.split(',') : []) {
      quantities.set(stockPk, undefined)
    }
    parts.set(pk, { stock: quantities })
  }
  for (const candidate of decided?.candidates ?? []) {
    if (candidate.kind !== 'part') {
      continue
    }
    const part = parts.get(candidate.part.pk)
    for (const item of candidate.stock) {
      if (part?.stock.has(item.pk)) {
        part.stock.set(item.pk, item.quantity)
      }
    }
  }
  return parts
}

async function searchAt(client: PoolClient, lotId: string, generation: bigint) {
  const rows = await selectSearch(client, lotId, generation)
  return rows[0]
}

function decodeResult(bytes: Buffer | null, digest: Buffer | null): MatchResult | undefined {
  if (!bytes || !digest) {
    return undefined
  }
  return decodeMatchResult(bytes, digest)
}

/**
 * Under the lot's Match lock: the settled outcome pass 3 runs from, or why it can't run. A lot
 * with an open question, a pending search or pending identity work, or no outcome in force for
 * its identity (identifying isn't settled) isn't validated; neither is one whose executable
 * target, the Part its Capture binding gives preparation, disagrees with that outcome. Nothing
 * here changes the lot's Match state.
 */
export async function validationStanding(
  client: PoolClient,
  lotId: string,
  /** The Part preparation would add the lot's stock to (`resolvedTarget`). */
  resolved: ResolvedTarget,
): Promise<{ standing: ValidationStanding } | { refusal: ValidationRefusal }> {
  const row = await lockMatch(client, lotId)
  if (!row) {
    return refusal(
      'match_not_searched',
      'Match hasn’t searched this lot. Search it in the Match step before preparing.',
    )
  }
  if (questionOpen(row)) {
    return refusal(
      'match_question_open',
      'This lot has an open match question. Answer it in the Match step before preparing.',
    )
  }
  if (searchPending(row)) {
    return refusal(
      'match_search_pending',
      'Match is still searching for this lot. Prepare again once the search has settled.',
    )
  }
  if (await identityWorkPending(client, lotId)) {
    return refusal(
      'match_identity_work_pending',
      'Research’s change to this lot’s identity is still being applied. Prepare again once it has.',
    )
  }
  if (!(await matchIdentityCurrent(client, row))) {
    return refusal(
      'match_identity_stale',
      'The evidence this lot’s identity rests on changed since Match decided it. Prepare again once Examine has looked again and Match has searched it.',
    )
  }
  const outcome = await currentOutcome(client, row)
  const settled =
    outcome !== undefined &&
    row.state !== 'held' &&
    outcome.outcome.basis.kind !== 'identify' &&
    (await outcomePinned(client, row, outcome))
  if (!outcome || !settled) {
    return refusal(
      'match_outcome_unsettled',
      'Match has no settled outcome for this lot’s identity. Decide it in the Match step before preparing.',
    )
  }
  const basis = outcome.outcome.basis
  if (basis.kind === 'decision' && basis.decision === 'already_imported') {
    return refusal(
      'match_already_imported',
      'Match recorded this lot as already imported, so it isn’t approved again.',
    )
  }
  const target = decidedTarget(outcome, coveredParts(outcome.covered, undefined).keys())
  if (!targetAgrees(target, resolved)) {
    return refusal('match_target_disagrees', targetDisagreement(target, resolved))
  }
  if (!sameBinding(await currentBinding(client, lotId), row.binding)) {
    return refusal(
      'match_binding_changed',
      'Capture binds this lot differently from what Match last searched. Prepare again once Match has searched it.',
    )
  }
  const latest = await searchAt(client, lotId, row.settledGeneration)
  const keysDigest = latest?.keysDigest
  if (!latest || !keysDigest) {
    return refusal(
      'match_outcome_unsettled',
      'Match has no settled outcome for this lot’s identity. Decide it in the Match step before preparing.',
    )
  }
  const decided =
    outcome.generation === row.settledGeneration
      ? latest
      : await searchAt(client, lotId, outcome.generation)
  const asked = await answeredQuestion(client, outcome.questionId)
  return {
    standing: {
      lotId,
      pin: {
        generation: row.searchGeneration,
        identityRevision: row.identityRevision,
        outcomeRevision: outcome.revision,
        keysDigest,
      },
      request: decodeRequest(latest.requestBytes),
      outcome: outcome.outcome,
      targetPartPk: outcomeTarget(outcome),
      covered: coveredParts(
        outcome.covered,
        asked ?? decodeResult(decided?.resultBytes ?? null, decided?.resultDigest ?? null),
      ),
      decided: target,
      madePartPk: resolved.kind === 'prior' ? resolved.pk : null,
      chosen: decided ? decodeRequest(decided.requestBytes).reason === 'operator_choice' : false,
      own: outcomeTarget(outcome) !== null && operatorsChoice(outcome),
      inactiveAccepted: acceptedInactive(asked, outcome.targetPartPk),
    },
  }
}

/** What pass 3 found, before it is compared with the outcome. */
export interface ValidationSearch {
  kind: 'search' | 'no_searchable_key' | 'operator_choice'
  /** The Parts and lots the rerun search found; none when nothing strong could be searched. */
  candidates: MatchCandidateDto[] | 'unavailable' | 'not_searched'
  /** The Parts among them that InvenTree marks as inactive, when there are any. */
  inactive?: string[]
  /**
   * For the operator's choice of an existing Part, that Part's detail read, which no search finds:
   * whether it still exists and has an image, which the plan needs.
   */
  chosenPart?: { pk: string; has_image: boolean; active: boolean } | 'not_found' | 'unavailable'
  /** The import reference lookup in this app's retained contribution history: a local result. */
  approvals: ContributionApproval[]
  contribution?: MatchContributionHitDto
}

/**
 * Reruns Match's search for one lot with its final identifiers, outside any transaction, keeping
 * every Part and stock item it finds rather than the five a question shows, then
 * looks up its import reference in the retained contribution history, the local check closest to
 * publication. Every remote read goes through `reader`, including the stock read that reports a
 * readable hit's stock status.
 */
export async function validationSearch(
  pool: Pool,
  config: ProcessingConfig,
  reader: MatchReader | undefined,
  standing: Pick<ValidationStanding, 'lotId' | 'request' | 'targetPartPk'> &
    Partial<Pick<ValidationStanding, 'chosen' | 'own'>>,
  deadline: number,
): Promise<ValidationSearch> {
  if (standing.chosen && typeof standing.targetPartPk === 'string') {
    return chosenPartValidation(pool, config, reader, standing.lotId, standing.targetPartPk)
  }
  const strong = searchable(standing.request.keys)
  const chosenPart =
    standing.own && standing.targetPartPk !== null
      ? await chosenPartRead(reader, standing.targetPartPk)
      : undefined
  let candidates: ValidationSearch['candidates'] = 'not_searched'
  let inactive: string[] = []
  if (strong) {
    const found = reader
      ? await remoteCandidates(pool, config, reader, standing.request, deadline, {
          kind: 'validation',
          target: standing.targetPartPk,
        })
      : 'unavailable'
    candidates = found === 'unavailable' ? found : found.candidates
    inactive = found === 'unavailable' ? [] : found.inactive
  }
  const approvals = await transaction(pool, (client) =>
    contributionApprovals(client, config, standing.lotId),
  )
  const contribution = await contributionHitOf(approvals, reader)
  return {
    kind: strong ? 'search' : chosenPart ? 'operator_choice' : 'no_searchable_key',
    candidates,
    ...(inactive.length ? { inactive } : {}),
    ...(chosenPart ? { chosenPart } : {}),
    approvals,
    ...(contribution ? { contribution } : {}),
  }
}

/** The chosen Part's detail read; anything but a found Part or a 404 is unavailable. */
async function chosenPartRead(
  reader: MatchReader | undefined,
  pk: string,
): Promise<NonNullable<ValidationSearch['chosenPart']>> {
  if (!reader) {
    return 'unavailable'
  }
  const read = await reader.part(pk)
  if (read.kind === 'found') {
    return { pk: read.value.pk, has_image: read.value.has_image, active: read.value.active }
  }
  return read.kind === 'not_found' ? 'not_found' : 'unavailable'
}

/**
 * Pass 3 for the operator's choice of an existing Part (Mitch's decision, 2026-11-30): no search,
 * since the operator chose the Part rather than Match finding it. The Part is read by PK for
 * whether it still exists and has an image, and the import reference is looked up as for any lot.
 */
async function chosenPartValidation(
  pool: Pool,
  config: ProcessingConfig,
  reader: MatchReader | undefined,
  lotId: string,
  partPk: string,
): Promise<ValidationSearch> {
  const chosenPart = await chosenPartRead(reader, partPk)
  const approvals = await transaction(pool, (client) =>
    contributionApprovals(client, config, lotId),
  )
  const contribution = await contributionHitOf(approvals, reader)
  return {
    kind: 'operator_choice',
    candidates: 'not_searched',
    chosenPart,
    approvals,
    ...(contribution ? { contribution } : {}),
  }
}

/** Whether pass 3 read the Part the lot's stock goes to as inactive. */
export function targetInactive(
  found: Pick<ValidationSearch, 'inactive' | 'chosenPart'>,
  targetPartPk: string | null,
) {
  return (
    (typeof found.chosenPart === 'object' && !found.chosenPart.active) ||
    (targetPartPk !== null && found.inactive?.includes(targetPartPk) === true)
  )
}

/** One reason pass 3 blocks a lot. */
export type ValidationFinding =
  | { kind: 'part_not_covered'; part_pk: string; name: string }
  | { kind: 'stock_not_covered'; part_pk: string; stock_pk: string }
  | { kind: 'target_not_found'; part_pk: string }
  | { kind: 'target_inactive'; part_pk: string }
  | { kind: 'contribution'; hit: MatchContributionHitDto }
  | { kind: 'unavailable' }
  | { kind: 'unsearchable' }

/**
 * Pass 3's findings against the lot's settled outcome. A clear verdict covers no candidate; a
 * decision covers the Parts its question showed and their stock with the lot's batch code. The
 * Part an earlier round made for the lot is covered too, but none of its stock. A
 * Part the outcome didn't cover, a covered Part's stock that is new or whose quantity changed,
 * an add-stock target no longer found, or an approval of the lot's original contribution blocks.
 * Only a new Part decision may be validated without a strong key, besides the operator's choice
 * of an existing Part. That blocks when the Part can't be read or is gone. A target that became
 * inactive after the operator took it blocks too.
 */
export function validationFindings(
  standing: Pick<
    ValidationStanding,
    'outcome' | 'targetPartPk' | 'covered' | 'madePartPk' | 'own' | 'inactiveAccepted'
  >,
  found: Pick<ValidationSearch, 'candidates' | 'contribution' | 'chosenPart' | 'inactive'>,
): ValidationFinding[] {
  const findings: ValidationFinding[] = []
  if (found.contribution) {
    findings.push({ kind: 'contribution', hit: found.contribution })
  }
  const target = standing.targetPartPk
  if (target !== null && targetInactive(found, target) && !standing.inactiveAccepted) {
    findings.push({ kind: 'target_inactive', part_pk: target })
  }
  if (found.chosenPart !== undefined) {
    if (found.chosenPart === 'unavailable') {
      findings.push({ kind: 'unavailable' })
    } else if (found.chosenPart === 'not_found' && target !== null) {
      findings.push({ kind: 'target_not_found', part_pk: target })
    }
    if (found.candidates === 'not_searched') {
      return findings
    }
  }
  if (found.candidates === 'unavailable') {
    if (found.chosenPart !== 'unavailable') {
      findings.push({ kind: 'unavailable' })
    }
    return findings
  }
  if (found.candidates === 'not_searched') {
    const basis = standing.outcome.basis
    if (!(basis.kind === 'decision' && basis.decision === 'new_part')) {
      findings.push({ kind: 'unsearchable' })
    }
    return findings
  }
  const parts = found.candidates.filter((candidate) => candidate.kind === 'part')
  for (const candidate of parts) {
    const covered = standing.covered.get(candidate.part.pk)
    const known = [standing.madePartPk, standing.own ? standing.targetPartPk : null]
    if (!covered && !known.includes(candidate.part.pk)) {
      findings.push({
        kind: 'part_not_covered',
        part_pk: candidate.part.pk,
        name: candidate.part.ipn ?? candidate.part.name,
      })
      continue
    }
    for (const item of candidate.stock) {
      const changed =
        !covered?.stock.has(item.pk) ||
        (covered.stock.get(item.pk) !== undefined && covered.stock.get(item.pk) !== item.quantity)
      if (changed) {
        findings.push({ kind: 'stock_not_covered', part_pk: candidate.part.pk, stock_pk: item.pk })
      }
    }
  }
  if (
    target !== null &&
    !found.chosenPart &&
    !parts.some((candidate) => candidate.part.pk === target)
  ) {
    findings.push({ kind: 'target_not_found', part_pk: target })
  }
  return findings
}

/** Why approval, or publication of a preparation, refuses a lot's recorded validation now. */
export type ApprovalMatchRefusal =
  | 'match_validation_required'
  | 'match_question_open'
  | 'match_identity_work_pending'
  | 'match_identity_stale'
  | 'match_search_newer'
  | 'match_identity_changed'
  | 'match_outcome_changed'

/**
 * Under the lot's Match lock, the same lock that requests searches: whether the Match state a
 * validation pinned is still the lot's. A question opened, identity work pending, an identity
 * resting on proposals no longer current, any newer
 * search requested (settled or not, an equivalent Check again included), or a changed identity
 * or outcome revision refuses it.
 */
export async function pinnedValidationRefusal(
  client: PoolClient,
  lotId: string,
  pin: Pick<ValidationPin, 'generation' | 'identityRevision' | 'outcomeRevision'>,
): Promise<ApprovalMatchRefusal | null> {
  const row = await lockMatch(client, lotId)
  if (!row) {
    return 'match_validation_required'
  }
  if (questionOpen(row)) {
    return 'match_question_open'
  }
  if (await identityWorkPending(client, lotId)) {
    return 'match_identity_work_pending'
  }
  if (!(await matchIdentityCurrent(client, row))) {
    return 'match_identity_stale'
  }
  if (row.searchGeneration !== pin.generation) {
    return 'match_search_newer'
  }
  if (row.identityRevision !== pin.identityRevision) {
    return 'match_identity_changed'
  }
  if (row.outcomeRevision !== pin.outcomeRevision) {
    return 'match_outcome_changed'
  }
  return null
}
