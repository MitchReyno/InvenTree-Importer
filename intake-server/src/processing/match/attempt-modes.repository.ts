import { and, desc, eq } from 'drizzle-orm'
import type { PoolClient } from 'pg'

import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'

import { processingAttemptModes } from './schema.ts'

const MATCH_ITEMS = `SELECT i.id, i.seq::text AS seq, c.change
  FROM public.agent_session_inbox i
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(i.payload->'changes')='array' THEN i.payload->'changes' ELSE '[]'::jsonb END
  ) AS c(change)
  WHERE i.session_lineage_id=$1 AND i.kind='revision'
    AND c.change->>'kind'='match' AND c.change ? 'mode'`

export function selectAppliedMode(
  client: PoolClient,
  attemptId: string,
  lotId: string | undefined,
) {
  return executeDatabaseQuery(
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
}

export function insertAttemptMode(
  client: PoolClient,
  row: typeof processingAttemptModes.$inferInsert,
) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(processingAttemptModes).values(row).onConflictDoNothing(),
  )
}

export function selectPendingMatchItems(client: PoolClient, lineageId: string, lotId: string) {
  return client.query<{ id: string; seq: string; change: Record<string, unknown> }>(
    `${MATCH_ITEMS} AND c.change->>'lot_id'=$2
       AND i.seq > COALESCE((SELECT acked_seq FROM public.agent_session_cursor
                             WHERE session_lineage_id=$1), 0)
       AND NOT EXISTS (SELECT 1 FROM public.agent_session_inbox_withdrawal w WHERE w.item_id=i.id)
     ORDER BY i.seq`,
    [lineageId, lotId],
  )
}

export function selectContinuationOwed(client: PoolClient, attemptId: string) {
  return client.query<{ owed: boolean }>(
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
}

export function selectOwedModes(client: PoolClient, attemptId: string, lotIds: string[] | null) {
  return client.query<{ inbox_item_id: string }>(
    `SELECT inbox_item_id FROM public.processing_attempt_mode
     WHERE attempt_id=$1 AND applied AND NOT continued
       AND ($2::uuid[] IS NULL OR lot_id = ANY($2::uuid[]))`,
    [attemptId, lotIds],
  )
}

export function updateModesContinued(
  client: PoolClient,
  attemptId: string,
  inboxItemIds: string[] | null,
  lotId: string | null,
  continued: boolean,
) {
  return client.query(
    `UPDATE public.processing_attempt_mode SET continued=$4
     WHERE attempt_id=$1 AND applied AND NOT continued
       AND ($2::uuid[] IS NULL OR inbox_item_id = ANY($2::uuid[]))
       AND ($3::uuid IS NULL OR lot_id=$3)`,
    [attemptId, inboxItemIds, lotId, continued],
  )
}

export function selectAcknowledgedMatchItems(
  client: PoolClient,
  lineageId: string,
  fromSeq: string,
  toSeq: string,
) {
  return client.query<{ id: string; seq: string; change: Record<string, unknown> }>(
    `${MATCH_ITEMS} AND i.seq > $2 AND i.seq <= $3 ORDER BY i.seq`,
    [lineageId, fromSeq, toSeq],
  )
}
