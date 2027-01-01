import type { PoolClient } from 'pg'
import { acknowledgedMatchInboxItems, pendingMatchInboxItems } from '#/agents/reads.service.ts'
import {
  validate,
  type MatchBindingDto,
  type MatchIdentityDto,
  type MatchOutcomeDto,
  type SealedMatchDto,
  type StageModeDto,
} from '@invimport/contracts'
import type { MatchStage } from '#/processing/match-outcome.ts'
import { pinnedIdentityCurrent } from '#/processing/stable-identity.service.ts'
import { pinsOf } from './identity.service.ts'
import {
  currentBinding,
  currentOutcome,
  decodeIdentity,
  readMatch,
  sameBinding,
  searchPending,
  type MatchRow,
} from './state.service.ts'
import { memberSealedBinding, jobCurrentAttempt } from '#/processing/reads.service.ts'
import {
  insertAttemptMode,
  selectAppliedMode,
  selectContinuationOwed,
  selectOwedModes,
  updateModesContinued,
} from './attempt-modes.repository.ts'
import { selectOutcomeBasis } from './outcomes.repository.ts'
import {
  selectIdentityWorkPending,
  selectMergedRevisions,
  selectQuestionProposals,
} from './identity-work.repository.ts'
import { selectReliesOnMovedOutcome } from './match.repository.ts'
import { searchedIdentityCited } from './searches.repository.ts'

/** The mode an outcome sets for a stage, or none when it skips the stage or holds it. */
export function stageModeOf(outcome: MatchOutcomeDto, stage: MatchStage): StageModeDto | undefined {
  const mode = stage === 'research' ? outcome.research : outcome.images
  if (mode.mode === 'skipped' || mode.mode === 'waiting') {
    return undefined
  }
  return mode
}

/** The latest mode an attempt applied from an acknowledged `match` item, if any. */
export async function appliedMode(client: PoolClient, attemptId: string, lotId?: string) {
  const rows = await selectAppliedMode(client, attemptId, lotId)
  return rows[0]
}

/**
 * Whether work sealed under one Capture binding may carry on under another: the same binding, or,
 * only under a New Part decision (which gives a lot with no Part a draft of its own), a lot that
 * had no Part now on a draft. Any other relink, Capture's own included, starts the work afresh.
 */
export function bindingContinues(
  sealed: MatchBindingDto | undefined,
  current: MatchBindingDto,
  basis: MatchOutcomeDto['basis'] | undefined,
) {
  if (!sealed) {
    return false
  }
  if (sameBinding(sealed, current)) {
    return true
  }
  const newPart = basis?.kind === 'decision' && basis.decision === 'new_part'
  return (
    newPart &&
    sealed.part_subject_id === null &&
    sealed.part_pk === null &&
    current.part_pk === null &&
    sealed.operator === current.operator &&
    sealed.draft === current.draft
  )
}

/**
 * What an attempt works under now: the mode of the latest `match` item it acknowledged while
 * current, with the Capture binding it applied under, else what it was sealed with.
 */
export async function effectiveMatch(
  client: PoolClient,
  attemptId: string,
  sealed: SealedMatchDto | undefined,
  /** The lot, for a lot group's attempt, whose lots each have their own mode. */
  lotId?: string,
): Promise<SealedMatchDto | undefined> {
  const applied = await appliedMode(client, attemptId, lotId)
  if (!applied) {
    return sealed
  }
  const basis = await outcomeBasis(client, applied.lotId, applied.outcomeRevision)
  validate('StageMode', applied.mode)
  const binding = applied.binding ?? sealed?.binding
  return {
    outcome: basis ? { revision: applied.outcomeRevision.toString(), basis } : null,
    mode: applied.mode,
    ...(binding ? { binding } : {}),
    identity_revision: applied.identityRevision.toString(),
  }
}

async function outcomeBasis(client: PoolClient, lotId: string, revision: bigint) {
  const rows = await selectOutcomeBasis(client, lotId, revision.toString())
  return rows.rows[0]?.basis
}

/** A `match` item as the inbox keeps it: a revision whose change carries a mode. */
interface MatchItem {
  id: string
  seq: bigint
  lotId: string
  outcomeRevision: bigint
  generation: bigint
  identityRevision: bigint
  mode: StageModeDto
}

function matchItemOf(row: { id: string; seq: string; change: Record<string, unknown> }): MatchItem {
  const change = row.change as {
    lot_id: string
    to: string
    generation: string
    identity_revision: string
    mode: StageModeDto
  }
  return {
    id: row.id,
    seq: BigInt(row.seq),
    lotId: change.lot_id,
    outcomeRevision: BigInt(change.to),
    generation: BigInt(change.generation),
    identityRevision: BigInt(change.identity_revision),
    mode: change.mode,
  }
}

/** The lineage's `match` items for a lot that it hasn't acknowledged yet, oldest first. */
export async function pendingMatchItems(client: PoolClient, lineageId: string, lotId: string) {
  const rows = await pendingMatchInboxItems(client, lineageId, lotId)
  return rows.rows.map(matchItemOf)
}

/** Whether a `match` item still names the lot's current search, outcome and identity. */
async function itemCurrent(client: PoolClient, row: MatchRow | undefined, item: MatchItem) {
  if (!row || searchPending(row)) {
    return false
  }
  if (row.state === 'question' || row.state === 'held' || row.state === 'unavailable') {
    return false
  }
  const current =
    row.settledGeneration === item.generation &&
    row.outcomeRevision === item.outcomeRevision &&
    row.identityRevision === item.identityRevision
  return current && !(await identityWorkPending(client, row.lotId))
}

/** Whether Research's identity work for the lot is recorded and not yet applied. */
export async function identityWorkPending(client: PoolClient, lotId: string) {
  const rows = await selectIdentityWorkPending(client, lotId)
  return rows.rows[0]?.pending === true
}

/** Whether the lineage has a `match` item for the lot that ends its wait now, unacknowledged. */
export async function currentMatchItemPending(
  client: PoolClient,
  lineageId: string,
  lotId: string,
) {
  const row = await readMatch(client, lotId)
  for (const item of await pendingMatchItems(client, lineageId, lotId)) {
    if (await itemCurrent(client, row, item)) {
      return true
    }
  }
  return false
}

/**
 * Applies the `match` items a session acknowledged, in sequence order, in the commit that
 * acknowledges them: each item still naming the lot's current search, outcome and identity sets
 * the attempt's mode; one that no longer does is recorded as obsolete and changes nothing. Read
 * without the Match row lock, so a newer outcome committed meanwhile leaves the applied revision
 * behind it, which the claim gate then holds. Returns whether it recorded any item's mode.
 */
export async function applyAcknowledgedModes(
  client: PoolClient,
  lineageId: string,
  fromSeq: bigint,
  toSeq: bigint,
): Promise<boolean> {
  const rows = await acknowledgedMatchInboxItems(
    client,
    lineageId,
    fromSeq.toString(),
    toSeq.toString(),
  )
  if (!rows.rows.length) {
    return false
  }
  const attempt = await jobCurrentAttempt(client, lineageId)
  const attemptId = attempt.rows[0]?.attempt_id
  if (!attemptId) {
    return false
  }
  // The binding the attempt works under now: the one its last applied mode recorded, else sealed.
  for (const item of rows.rows.map(matchItemOf)) {
    const sealed =
      (await appliedMode(client, attemptId, item.lotId))?.binding ??
      (await sealedBinding(client, attemptId, lineageId))
    const row = await readMatch(client, item.lotId)
    const binding = await currentBinding(client, item.lotId)
    const outcome = row ? await currentOutcome(client, row) : undefined
    const applied =
      (await itemCurrent(client, row, item)) &&
      sameBinding(row?.binding, binding) &&
      bindingContinues(sealed, binding, outcome?.outcome.basis)
    await insertAttemptMode(client, {
      inboxItemId: item.id,
      attemptId,
      lotId: item.lotId,
      outcomeRevision: item.outcomeRevision,
      generation: item.generation,
      identityRevision: item.identityRevision,
      mode: item.mode,
      binding: applied ? binding : null,
      applied,
    })
  }
  return true
}

/** The Capture binding an attempt's input sealed. */
async function sealedBinding(client: PoolClient, attemptId: string, jobId: string) {
  // The lot's own sealed input: a lot group's lots each have theirs.
  const rows = await memberSealedBinding(client, attemptId, jobId)
  return rows.rows[0]?.binding ?? undefined
}

/**
 * Whether the attempt applied a mode it hasn't had a turn in yet: its settlement then queues the
 * session again, and the claim that starts that turn marks it continued.
 */
export async function continuationOwed(client: PoolClient, attemptId: string) {
  const rows = await selectContinuationOwed(client, attemptId)
  return rows.rows[0]?.owed === true
}

/** The `match` items of the modes an attempt applied and still owes a turn in. */
export async function owedModes(
  client: PoolClient,
  attemptId: string,
  /** For a lot group, only the lots this turn can work on; a held lot keeps its debt. */
  lotIds?: readonly string[],
) {
  const rows = await selectOwedModes(client, attemptId, lotIds ? [...lotIds] : null)
  return rows.rows.map((row) => row.inbox_item_id)
}

/**
 * The attempt has worked in its applied modes: it published, or a turn that started owing them
 * settled having run. With ids, only those modes; one applied during that turn stays owed.
 */
export async function markModesContinued(
  client: PoolClient,
  attemptId: string,
  inboxItemIds?: readonly string[],
  /** Only this lot's modes, as when one lot of a group publishes. */
  lotId?: string,
) {
  if (inboxItemIds?.length === 0) {
    return
  }
  await updateModesContinued(
    client,
    attemptId,
    inboxItemIds ? [...inboxItemIds] : null,
    lotId ?? null,
    true,
  )
}

/**
 * What a restarted lot attempt starts from: the lot's identity now, with the amendments merged into
 * it, and its revision; the sealed pins for work with no lot, or one Match hasn't seen.
 */
export async function restartIdentity(
  client: PoolClient,
  lotId: string | null,
  sealedPins: readonly string[],
) {
  const row = lotId ? await readMatch(client, lotId) : undefined
  return row
    ? { pins: pinsOf(decodeIdentity(row)), identityRevision: row.identityRevision.toString() }
    : { pins: [...sealedPins], identityRevision: undefined }
}

/**
 * Whether the parts of a lot's identity that say what the lot is are current: Examine's base and
 * the amendments, or the amendments alone where the caller checks the base itself. The one rule
 * for what stops a lot's work. A noted research/1 is never asked: it may go stale, but the search
 * keys it gave stand until `requestSearch` drops them.
 */
export async function identityPartsCurrent(
  client: PoolClient,
  identity: MatchIdentityDto,
  { base = true }: { base?: boolean } = {},
) {
  return pinnedIdentityCurrent(client, base ? pinsOf(identity) : (identity.amendments ?? []))
}

/** A lot session's work: the lot, and the attempt, lineage and Match outcome it was sealed with. */
export interface LotSessionWork {
  lotId: string
  attemptId: string
  lineageId: string
  sealed: SealedMatchDto | undefined
}

/**
 * Whether what the session stores for the lot rests on the lot's identity now: that identity is
 * current, and the session works under its revision, sealed or acknowledged. A lot Match has never
 * seen has no identity to compare.
 */
export async function identityPinCurrent(client: PoolClient, work: LotSessionWork) {
  const row = await readMatch(client, work.lotId)
  return !row || ((await worksUnder(client, row, work)) && (await rowIdentityCurrent(client, row)))
}

/**
 * Whether the lot's identity lets its session run, be claimed or be woken: it is current, and the
 * session works under its revision or has a current `match` item waiting that moves it there.
 * `lotMayRunSql` is the same rule for the queue scans; `held.repository.integration.test.ts` keeps the
 * two equal.
 */
export async function lotMayRun(client: PoolClient, work: LotSessionWork) {
  const row = await readMatch(client, work.lotId)
  if (!row) {
    return true
  }
  const moved =
    (await worksUnder(client, row, work)) ||
    (await currentMatchItemPending(client, work.lineageId, work.lotId))
  return moved && (await rowIdentityCurrent(client, row))
}

/** The proposals a lot's identity is made of now, which its sessions may rely on; none before one. */
export async function identitySources(client: PoolClient, lotId: string) {
  const row = await readMatch(client, lotId)
  return row ? pinsOf(decodeIdentity(row)) : []
}

/** Whether the proposal was ever part of an identity a search was made for. */
export function wasIdentitySource(client: PoolClient, lotId: string, proposalId: string) {
  return searchedIdentityCited(client, lotId, proposalId)
}

/** Whether the session has the row's revision: sealed, acknowledged, or made by its own amendment. */
async function worksUnder(
  client: PoolClient,
  row: MatchRow,
  { attemptId, sealed, lotId, lineageId }: LotSessionWork,
) {
  const now = row.identityRevision.toString()
  const effective = await effectiveMatch(client, attemptId, sealed, lotId)
  if (effective?.identity_revision === now) {
    return true
  }
  const own = await selectMergedRevisions(client, lotId, lineageId)
  return own.rows.some(({ revision }) => revision === now)
}

function rowIdentityCurrent(client: PoolClient, row: MatchRow) {
  return identityPartsCurrent(client, decodeIdentity(row))
}

/**
 * Whether the amendment that opened a question with no search is still current; true for a
 * question no amendment opened. A question resting on a stale amendment can't be answered, and a
 * search may replace it.
 */
export async function questionAmendmentCurrent(client: PoolClient, questionId: string) {
  const rows = await selectQuestionProposals(client, questionId)
  const opening = rows.rows.map((row) => row.proposal_id)
  return !opening.length || pinnedIdentityCurrent(client, opening)
}

/**
 * Proposals among these, and among those they rely on, that were published under a Match outcome
 * or identity revision their lot has moved on from (`processing_proposal_match`), as reads show
 * them stale. Identity work resting on one is refused or superseded.
 */
export async function reliesOnMovedOutcome(client: PoolClient, proposalIds: readonly string[]) {
  if (!proposalIds.length) {
    return false
  }
  const rows = await selectReliesOnMovedOutcome(client, proposalIds)
  return rows.rows[0]?.moved === true
}
