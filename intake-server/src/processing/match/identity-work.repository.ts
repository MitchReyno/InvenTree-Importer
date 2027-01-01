import { and, eq, isNull } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { processingIdentityWork, processingIdentityWorkSettlements } from './schema.ts'

export function selectPendingWork(client: PoolClient, lotId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ proposalId: processingIdentityWork.proposalId })
      .from(processingIdentityWork)
      .leftJoin(
        processingIdentityWorkSettlements,
        eq(processingIdentityWorkSettlements.proposalId, processingIdentityWork.proposalId),
      )
      .where(
        and(
          eq(processingIdentityWork.lotId, lotId),
          isNull(processingIdentityWorkSettlements.proposalId),
        ),
      )
      .limit(1),
  )
}

export function insertIdentityWork(
  client: PoolClient,
  row: typeof processingIdentityWork.$inferInsert,
) {
  return executeDatabaseQuery(queryDatabase(client).insert(processingIdentityWork).values(row))
}

export function insertWorkSettlement(
  client: PoolClient,
  row: typeof processingIdentityWorkSettlements.$inferInsert,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(processingIdentityWorkSettlements)
      .values(row)
      .onConflictDoNothing(),
  )
}

export function selectIdentityWork(client: PoolClient, proposalId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(processingIdentityWork)
      .where(eq(processingIdentityWork.proposalId, proposalId)),
  )
}

export function selectWorkSettlement(client: PoolClient, proposalId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: processingIdentityWorkSettlements.proposalId })
      .from(processingIdentityWorkSettlements)
      .where(eq(processingIdentityWorkSettlements.proposalId, proposalId)),
  )
}

export function selectMergedRevisions(client: PoolClient, lotId: string, lineageId: string) {
  return client.query<{ revision: string }>(
    `SELECT s.identity_revision::text AS revision FROM public.processing_identity_work w
     JOIN public.processing_identity_work_settlement s ON s.proposal_id=w.proposal_id
     WHERE w.lot_id=$1 AND w.lineage_id=$2 AND s.outcome='merged'`,
    [lotId, lineageId],
  )
}

export function selectPendingProposals(
  pool: Pool,
  configActorId: string,
  configTargetId: string,
  configTargetContextId: string,
  limit: number,
) {
  return pool.query<{ proposal_id: string }>(
    `SELECT w.proposal_id FROM public.processing_identity_work w
     JOIN public.capture_batch b ON b.id=w.batch_id
     WHERE b.actor_id=$1 AND b.target_id=$2 AND b.target_context_id=$3
       AND NOT EXISTS (SELECT 1 FROM public.processing_identity_work_settlement s
                       WHERE s.proposal_id=w.proposal_id)
     ORDER BY w.recorded_at, w.proposal_id
     LIMIT $4`,
    [configActorId, configTargetId, configTargetContextId, limit],
  )
}

export function selectIdentityWorkPending(client: PoolClient, lotId: string) {
  return client.query<{ pending: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM public.processing_identity_work w
       WHERE w.lot_id=$1 AND NOT EXISTS (
         SELECT 1 FROM public.processing_identity_work_settlement s WHERE s.proposal_id=w.proposal_id)
     ) AS pending`,
    [lotId],
  )
}

/**
 * The amendments whose own search asked this question. Decide again asks it from that search under
 * a new id, so they are found by the search, not the id their settlement names.
 */
export function selectQuestionProposals(client: PoolClient, questionId: string) {
  return client.query<{ proposal_id: string }>(
    `SELECT s.proposal_id FROM public.processing_match_question q
     JOIN public.processing_match_question asked
       ON asked.lot_id=q.lot_id AND asked.generation=q.generation
     JOIN public.processing_identity_work_settlement s ON s.question_id=asked.id
     WHERE q.id=$1`,
    [questionId],
  )
}

export function selectLabelSuggestion(client: PoolClient, lotId: string, applied: string[]) {
  return client.query<{ proposal_id: string; label_suggestion: string }>(
    `SELECT s.proposal_id, s.label_suggestion
     FROM public.processing_identity_work_settlement s
     JOIN public.processing_identity_work w ON w.proposal_id=s.proposal_id
     WHERE w.lot_id=$1 AND s.outcome='merged' AND s.label_suggestion IS NOT NULL
       AND s.proposal_id = ANY($2::uuid[])
     ORDER BY s.settled_at DESC, s.proposal_id
     LIMIT 1`,
    [lotId, [...applied]],
  )
}

/**
 * The batch's amendments that Match has not turned down: those in their lot's identity now, those
 * still to be applied, and those whose question is open, asked again by Decide again or not.
 */
export function selectHeldAmendments(client: PoolClient, batchId: string) {
  return client.query<{ proposal_id: string }>(
    `SELECT w.proposal_id FROM public.processing_identity_work w
     JOIN public.processing_match m ON m.lot_id=w.lot_id
     LEFT JOIN public.processing_identity_work_settlement s ON s.proposal_id=w.proposal_id
     LEFT JOIN public.processing_match_question asked ON asked.id=s.question_id
     WHERE w.batch_id=$1 AND w.kind='amendment'
       AND (s.proposal_id IS NULL
         OR EXISTS (SELECT 1 FROM public.processing_match_question q
                    WHERE q.lot_id=asked.lot_id AND q.generation=asked.generation
                      AND q.state='open')
         OR convert_from(m.identity_bytes,'UTF8')::jsonb->'amendments' ? w.proposal_id::text)`,
    [batchId],
  )
}
