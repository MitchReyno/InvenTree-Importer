import type { MatchBindingDto } from '@invimport/contracts'
import { and, eq } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { anyFailingSql } from '../inputs.repository.ts'
import { restsOnSql } from '../proposal-links.repository.ts'
import { processingMatches, type MatchRowState } from './schema.ts'

type MatchRow = typeof processingMatches.$inferSelect

type Scope = { actorId: string; targetId: string; targetContextId: string }

/**
 * Whether any of these proposals, a SQL array of ids, or any they rely on was published under a
 * Match outcome or identity its lot has moved on from.
 */
const movedOutcomeSql = (ids: string) => `EXISTS (
  WITH RECURSIVE ${restsOnSql(`SELECT unnest(${ids}) AS id`)}
  SELECT 1 FROM rests r
  JOIN public.processing_proposal_match pm ON pm.proposal_id=r.id
  JOIN public.processing_match m ON m.lot_id=pm.lot_id
  WHERE m.outcome_revision<>pm.outcome_revision OR m.identity_revision<>pm.identity_revision
    OR public.processing_match_binding(pm.lot_id) IS DISTINCT FROM pm.binding)`

/**
 * The amendments behind Match row `m`: those in its identity, and the one that opened its question.
 * A question whose last search couldn't read InvenTree has been searched for already, so it waits
 * for Check again.
 */
const AMENDMENTS_BEHIND = `(ARRAY(SELECT jsonb_array_elements_text(
    convert_from(m.identity_bytes,'UTF8')::jsonb->'amendments')::uuid)
  || ARRAY(SELECT w.proposal_id FROM public.processing_identity_work w
    JOIN public.processing_identity_work_settlement s ON s.proposal_id=w.proposal_id
    JOIN public.processing_match_question asked ON asked.id=s.question_id
    JOIN public.processing_match_question q
      ON q.lot_id=asked.lot_id AND q.generation=asked.generation
    WHERE m.state='question' AND w.lot_id=m.lot_id AND q.id=m.question_id))`

/** Whether an amendment behind Match row `m` no longer holds: `staleBehind` in SQL. */
const STALE_AMENDMENT = `(cardinality(${AMENDMENTS_BEHIND}) > 0
  AND (${anyFailingSql(AMENDMENTS_BEHIND)} OR ${movedOutcomeSql(AMENDMENTS_BEHIND)}))`

/**
 * One page of the scope's lots whose Capture binding has moved on from Match's, or whose identity
 * or open question rests on an amendment that went stale, oldest look or write first. `looks` is a
 * jsonb array of `{ lot_id, skip, looked_at }`: a skipped lot is left out, and a look orders its lot
 * by the later of that look and the lot's last Match write.
 */
export async function driftedLots(
  db: Pool | PoolClient,
  scope: Scope,
  looks: string,
  limit: number,
) {
  const result = await db.query<{ lot_id: string; batch_id: string; stream_id: string }>(
    `WITH looked AS (
       SELECT l.lot_id, l.skip, l.looked_at
       FROM jsonb_to_recordset($5::jsonb) AS l(lot_id uuid, skip boolean, looked_at timestamptz)
     )
     SELECT m.lot_id, m.batch_id, b.stream_id FROM public.processing_match m
     JOIN public.capture_batch b ON b.id=m.batch_id
     LEFT JOIN looked l ON l.lot_id=m.lot_id
     WHERE b.actor_id=$1 AND b.target_id=$2 AND b.target_context_id=$3 AND NOT b.archived
       AND m.search_generation=m.settled_generation
       AND NOT EXISTS (SELECT 1 FROM public.capture_lot_retirement r WHERE r.lot_id=m.lot_id)
       AND (public.processing_match_binding(m.lot_id) IS DISTINCT FROM m.binding
            OR m.state='question' AND EXISTS (SELECT 1 FROM public.processing_match_question q
                       WHERE q.id=m.question_id AND q.state='open' AND q.kind='contribution')
            OR ${STALE_AMENDMENT})
       AND l.skip IS NOT TRUE
     ORDER BY GREATEST(l.looked_at, m.updated_at), m.lot_id
     LIMIT $4`,
    [scope.actorId, scope.targetId, scope.targetContextId, limit, looks],
  )
  return result.rows
}

/**
 * The scope's live batches with a lot whose Match is open or a job no session has claimed, those
 * with a lot in an `asking` state first. Neither has a current attempt to be found by.
 */
export async function selectWaitingBatches(
  client: PoolClient,
  scope: Scope,
  states: { settled: readonly MatchRowState[]; asking: readonly MatchRowState[] },
  openBatchId: string | null,
  limit: number,
) {
  const result = await client.query<{ batch_id: string; asks: boolean }>(
    `WITH waiting AS (
       SELECT m.batch_id, m.lot_id, m.state = ANY($4::text[]) AS asks
       FROM public.processing_match m
       WHERE NOT m.state = ANY($5::text[]) OR m.search_generation > m.settled_generation
       UNION ALL
       SELECT j.batch_id, j.subject_id, false FROM public.processing_job j
       WHERE j.state='unclaimed'
     )
     SELECT w.batch_id, bool_or(w.asks) AS asks FROM waiting w JOIN public.capture_batch b ON b.id=w.batch_id
     WHERE b.actor_id=$1 AND b.target_id=$2 AND b.target_context_id=$3 AND NOT b.archived
       AND b.id IS DISTINCT FROM $6::uuid
       AND NOT EXISTS (SELECT 1 FROM public.capture_lot_retirement r WHERE r.lot_id=w.lot_id)
     GROUP BY w.batch_id ORDER BY asks DESC, w.batch_id
     LIMIT $7`,
    [
      scope.actorId,
      scope.targetId,
      scope.targetContextId,
      states.asking,
      states.settled,
      openBatchId,
      limit,
    ],
  )
  return result.rows
}

/**
 * Milliseconds until the earliest unsettled request of these batches is due, negative or zero
 * once one is due or has no backoff, and null when none is unsettled.
 */
export async function earliestRetryInMs(db: Pool | PoolClient, batchIds: readonly string[]) {
  const result = await db.query<{ due_in_ms: number | null }>(
    `SELECT CEIL(EXTRACT(EPOCH FROM (MIN(COALESCE(retry_after, now())) - now())) * 1000)::float8
              AS due_in_ms
     FROM public.processing_match_search
     WHERE settlement IS NULL AND batch_id = ANY($1::uuid[])`,
    [batchIds],
  )
  return result.rows[0]?.due_in_ms ?? null
}

export function lockMatchRows(client: PoolClient, lotIds: string[]) {
  return client.query(
    'SELECT 1 FROM public.processing_match WHERE lot_id = ANY($1::uuid[]) ORDER BY lot_id FOR SHARE NOWAIT',
    [lotIds],
  )
}

export function updateMatchHeld(
  client: PoolClient,
  lotId: string,
  state: MatchRowState,
  waits: MatchRow['waits'],
) {
  return client.query(
    `UPDATE public.processing_match SET state=$2, waits=$3::text[],
         question_id=NULL, updated_at=now() WHERE lot_id=$1`,
    [lotId, state, waits],
  )
}

export function updateMatchDecided(
  client: PoolClient,
  lotId: string,
  outcomeRevision: string,
  state: MatchRowState,
  waits: MatchRow['waits'],
) {
  return client.query(
    `UPDATE public.processing_match SET state=$3, waits=$4::text[], outcome_revision=$2,
       question_id=NULL, updated_at=now() WHERE lot_id=$1`,
    [lotId, outcomeRevision, state, waits],
  )
}

export function updateMatchReopened(
  client: PoolClient,
  lotId: string,
  outcomeRevision: string,
  questionId: string,
  state: MatchRowState,
  waits: MatchRow['waits'],
) {
  return client.query(
    `UPDATE public.processing_match SET state=$4, waits=$5::text[],
           outcome_revision=$2, question_id=$3, updated_at=now() WHERE lot_id=$1`,
    [lotId, outcomeRevision, questionId, state, waits],
  )
}

export function updateMatchAsked(
  client: PoolClient,
  lotId: string,
  settledGeneration: string,
  outcomeRevision: string,
  questionId: string,
  state: MatchRowState,
  waits: MatchRow['waits'],
) {
  return client.query(
    `UPDATE public.processing_match SET settled_generation=$2, outcome_revision=$3, state=$5,
       waits=$6::text[], question_id=$4, updated_at=now()
     WHERE lot_id=$1`,
    [lotId, settledGeneration, outcomeRevision, questionId, state, waits],
  )
}

export function selectReliesOnMovedOutcome(client: PoolClient, proposalIds: readonly string[]) {
  return client.query<{ moved: boolean }>(`SELECT ${movedOutcomeSql('$1::uuid[]')} AS moved`, [
    [...proposalIds],
  ])
}

export function selectBatchMatchIn(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(processingMatches)
      .where(eq(processingMatches.batchId, batchId))
      .orderBy(processingMatches.lotId),
  )
}

export function selectMatchLots(client: PoolClient, batchId: string, lotId: string | null) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(processingMatches)
      .where(
        lotId === null
          ? eq(processingMatches.batchId, batchId)
          : and(eq(processingMatches.batchId, batchId), eq(processingMatches.lotId, lotId)),
      )
      .orderBy(processingMatches.lotId),
  )
}

export function selectIdentityRevision(client: PoolClient, lotId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ identityRevision: processingMatches.identityRevision })
      .from(processingMatches)
      .where(eq(processingMatches.lotId, lotId)),
  )
}

export function updateMatch(
  client: PoolClient,
  values: Partial<
    Pick<MatchRow, 'settledGeneration' | 'outcomeRevision' | 'state' | 'waits' | 'questionId'>
  >,
  lotId: string,
  updatedAt: Date,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(processingMatches)
      .set({ ...values, updatedAt })
      .where(eq(processingMatches.lotId, lotId)),
  )
}

export function lockMatchRow(client: PoolClient, lotId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(processingMatches)
      .where(eq(processingMatches.lotId, lotId))
      .for('update'),
  )
}

export function selectMatch(client: PoolClient, lotId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(processingMatches)
      .where(eq(processingMatches.lotId, lotId)),
  )
}

export function upsertMatchSearching(
  client: PoolClient,
  lotId: string,
  batchId: string,
  identityBytes: Buffer,
  identityRevision: string,
  identityContentDigest: Buffer,
  searchGeneration: number,
  state: MatchRowState,
  waits: MatchRow['waits'],
) {
  return client.query<{ generation: string }>(
    `INSERT INTO public.processing_match
       (lot_id,batch_id,search_generation,state,waits,identity_bytes,binding,identity_revision,
        identity_content_digest)
     VALUES ($1,$2,$6,$7,$8::text[],$3,
       public.processing_match_binding($1),$4,$5)
     ON CONFLICT (lot_id) DO UPDATE
       SET search_generation=processing_match.search_generation+1,
           identity_bytes=EXCLUDED.identity_bytes,
           binding=EXCLUDED.binding,
           identity_revision=EXCLUDED.identity_revision,
           identity_content_digest=EXCLUDED.identity_content_digest,
           updated_at=now()
     RETURNING search_generation::text AS generation`,
    [
      lotId,
      batchId,
      identityBytes,
      identityRevision,
      identityContentDigest,
      searchGeneration,
      state,
      waits,
    ],
  )
}

export function selectBinding(client: PoolClient, lotId: string) {
  return client.query<{ binding: MatchBindingDto | null }>(
    'SELECT public.processing_match_binding($1) AS binding',
    [lotId],
  )
}

export function updateMatchBinding(client: PoolClient, lotId: string) {
  return client.query(
    `UPDATE public.processing_match SET binding=public.processing_match_binding($1), updated_at=now()
     WHERE lot_id=$1`,
    [lotId],
  )
}
