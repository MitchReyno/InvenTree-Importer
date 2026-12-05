import type { PoolClient } from 'pg'
import { and, desc, eq } from 'drizzle-orm'
import {
  validate,
  type MatchBindingDto,
  type MatchOutcomeDto,
  type SealedMatchDto,
  type StageModeDto,
} from '@invimport/contracts'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import type { MatchStage } from '#/processing/match-outcome.ts'
import { pinnedIdentityCurrent } from '#/processing/stable-identity.ts'
import { processingAttemptModes } from './schema.ts'
import {
  currentBinding,
  currentOutcome,
  decodeIdentity,
  readMatch,
  sameBinding,
  searchPending,
  type MatchRow,
} from './state.ts'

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
  const rows = await executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(processingAttemptModes)
      .where(
        and(
          eq(processingAttemptModes.attemptId, attemptId),
          eq(processingAttemptModes.applied, true),
          // A lot group's modes are each lot's own.
          lotId === undefined ? undefined : eq(processingAttemptModes.lotId, lotId),
        ),
      )
      .orderBy(
        desc(processingAttemptModes.acknowledgedAt),
        desc(processingAttemptModes.inboxItemId),
      )
      .limit(1),
  )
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
  const rows = await client.query<{ basis: MatchOutcomeDto['basis'] }>(
    `SELECT convert_from(outcome_bytes,'UTF8')::jsonb->'basis' AS basis
     FROM public.processing_match_outcome WHERE lot_id=$1 AND revision=$2`,
    [lotId, revision.toString()],
  )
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

const MATCH_ITEMS = `SELECT i.id, i.seq::text AS seq, c.change
  FROM public.agent_session_inbox i
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(i.payload->'changes')='array' THEN i.payload->'changes' ELSE '[]'::jsonb END
  ) AS c(change)
  WHERE i.session_lineage_id=$1 AND i.kind='revision'
    AND c.change->>'kind'='match' AND c.change ? 'mode'`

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
  const rows = await client.query<{ id: string; seq: string; change: Record<string, unknown> }>(
    `${MATCH_ITEMS} AND c.change->>'lot_id'=$2
       AND i.seq > COALESCE((SELECT acked_seq FROM public.agent_session_cursor
                             WHERE session_lineage_id=$1), 0)
       AND NOT EXISTS (SELECT 1 FROM public.agent_session_inbox_withdrawal w WHERE w.item_id=i.id)
     ORDER BY i.seq`,
    [lineageId, lotId],
  )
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
  const rows = await client.query<{ pending: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM public.processing_identity_work w
       WHERE w.lot_id=$1 AND NOT EXISTS (
         SELECT 1 FROM public.processing_identity_work_settlement s WHERE s.proposal_id=w.proposal_id)
     ) AS pending`,
    [lotId],
  )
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
  const rows = await client.query<{ id: string; seq: string; change: Record<string, unknown> }>(
    `${MATCH_ITEMS} AND i.seq > $2 AND i.seq <= $3 ORDER BY i.seq`,
    [lineageId, fromSeq.toString(), toSeq.toString()],
  )
  if (!rows.rows.length) {
    return false
  }
  const attempt = await client.query<{ attempt_id: string }>(
    'SELECT current_attempt_id AS attempt_id FROM public.processing_job WHERE id=$1',
    [lineageId],
  )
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
    await executeDatabaseQuery(
      queryDatabase(client)
        .insert(processingAttemptModes)
        .values({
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
        .onConflictDoNothing(),
    )
  }
  return true
}

/** The Capture binding an attempt's input sealed. */
async function sealedBinding(client: PoolClient, attemptId: string, jobId: string) {
  // The lot's own sealed input: a lot group's lots each have theirs.
  const rows = await client.query<{ binding: MatchBindingDto | null }>(
    `SELECT convert_from(i.manifest_bytes,'UTF8')::jsonb #> '{match,binding}' AS binding
     FROM public.processing_attempt_lot m JOIN public.processing_input i ON i.id=m.input_id
     WHERE m.attempt_id=$1 AND m.job_id=$2`,
    [attemptId, jobId],
  )
  return rows.rows[0]?.binding ?? undefined
}

/**
 * Whether the attempt applied a mode it hasn't had a turn in yet: its settlement then queues the
 * session again, and the claim that starts that turn marks it continued.
 */
export async function continuationOwed(client: PoolClient, attemptId: string) {
  const rows = await client.query<{ owed: boolean }>(
    // A lot that has left a lot group took its debt with it: only lots the attempt still holds
    // are owed a turn here.
    `SELECT EXISTS (SELECT 1 FROM public.processing_attempt_mode pm
       WHERE pm.attempt_id=$1 AND pm.applied AND NOT pm.continued
         AND (NOT EXISTS (SELECT 1 FROM public.processing_lot_group g WHERE g.attempt_id=$1)
           OR EXISTS (SELECT 1 FROM public.processing_attempt_lot m
                      JOIN public.processing_job j ON j.id=m.job_id
                      WHERE m.attempt_id=$1 AND m.state='active' AND j.subject_id=pm.lot_id))) AS owed`,
    [attemptId],
  )
  return rows.rows[0]?.owed === true
}

/** The `match` items of the modes an attempt applied and still owes a turn in. */
export async function owedModes(
  client: PoolClient,
  attemptId: string,
  /** For a lot group, only the lots this turn can work on; a held lot keeps its debt. */
  lotIds?: readonly string[],
) {
  const rows = await client.query<{ inbox_item_id: string }>(
    `SELECT inbox_item_id FROM public.processing_attempt_mode
     WHERE attempt_id=$1 AND applied AND NOT continued
       AND ($2::uuid[] IS NULL OR lot_id = ANY($2::uuid[]))`,
    [attemptId, lotIds ? [...lotIds] : null],
  )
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
  await client.query(
    `UPDATE public.processing_attempt_mode SET continued=true
     WHERE attempt_id=$1 AND applied AND NOT continued
       AND ($2::uuid[] IS NULL OR inbox_item_id = ANY($2::uuid[]))
       AND ($3::uuid IS NULL OR lot_id=$3)`,
    [attemptId, inboxItemIds ? [...inboxItemIds] : null, lotId ?? null],
  )
}

/**
 * What a restarted `/7` lot attempt starts from: the lot's merged identity (Examine's identity and
 * the amendments merged since) and its identity revision, when it is still the identity the
 * attempt was sealed with plus amendments; otherwise the sealed pins as they were.
 */
export async function restartIdentity(
  client: PoolClient,
  lotId: string | null,
  sealedPins: readonly string[],
) {
  const row = lotId ? await readMatch(client, lotId) : undefined
  if (!row) {
    return { pins: [...sealedPins], identityRevision: undefined }
  }
  const identity = decodeIdentity(row)
  const merged = [
    ...(identity.kind === 'examine' ? [identity.proposal_id] : []),
    ...(identity.amendments ?? []),
  ]
  const wanted = new Set(merged)
  if (!sealedPins.every((id) => wanted.has(id))) {
    return { pins: [...sealedPins], identityRevision: undefined }
  }
  return { pins: merged, identityRevision: row.identityRevision.toString() }
}

/**
 * Whether the amendment that opened a question with no search is still current; true for a
 * question no amendment opened. A question resting on a stale amendment can't be answered, and a
 * search may replace it.
 */
export async function questionAmendmentCurrent(client: PoolClient, questionId: string) {
  const rows = await client.query<{ proposal_id: string }>(
    'SELECT proposal_id FROM public.processing_identity_work_settlement WHERE question_id=$1',
    [questionId],
  )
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
  const rows = await client.query<{ moved: boolean }>(
    `WITH RECURSIVE relied(id) AS (
       SELECT unnest($1::uuid[])
       UNION
       SELECT (src->>'proposal_id')::uuid FROM relied r
       JOIN public.processing_proposal p ON p.id=r.id
       CROSS JOIN LATERAL jsonb_array_elements(p.relies_on->'sources') AS src
       WHERE src->>'kind'='proposal'
     )
     SELECT EXISTS (
       SELECT 1 FROM relied r
       JOIN public.processing_proposal_match pm ON pm.proposal_id=r.id
       JOIN public.processing_match m ON m.lot_id=pm.lot_id
       WHERE m.outcome_revision<>pm.outcome_revision OR m.identity_revision<>pm.identity_revision
         OR public.processing_match_binding(pm.lot_id) IS DISTINCT FROM pm.binding
     ) AS moved`,
    [[...proposalIds]],
  )
  return rows.rows[0]?.moved === true
}

/**
 * Whether every Research note an identity names was published under the lot's identity revision
 * now, and, given the outcome's basis, under a binding its work carries on under: only such
 * notes' keys may stand behind a decision.
 */
export async function notesCurrent(
  client: PoolClient,
  row: MatchRow,
  notes: readonly string[],
  binding?: { basis: MatchOutcomeDto['basis'] },
) {
  if (!notes.length) {
    return true
  }
  const rows = await client.query<{ identity_revision: string; binding: MatchBindingDto }>(
    `SELECT identity_revision::text, binding FROM public.processing_proposal_match
     WHERE proposal_id = ANY($1::uuid[])`,
    [[...notes]],
  )
  return (
    rows.rows.length === new Set(notes).size &&
    rows.rows.every(
      (note) =>
        BigInt(note.identity_revision) === row.identityRevision &&
        (!binding || bindingContinues(note.binding, row.binding, binding.basis)),
    )
  )
}
