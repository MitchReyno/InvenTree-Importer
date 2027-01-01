import type { Pool, PoolClient } from 'pg'
import { and, asc, eq, inArray } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { supportedIntents, supportedRecoveries, supportedResults } from '#/execution/schema.ts'

/** The run's reads made for a "nothing was made" answer, oldest first. */
export function selectNotMadeReads(client: Pool | PoolClient, runId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        operationKey: supportedIntents.operationKey,
        recoveryId: supportedIntents.recoveryId,
        ruledOutPks: supportedRecoveries.ruledOutPks,
        requestBytes: supportedIntents.requestBytes,
        requestDigest: supportedIntents.requestDigest,
        status: supportedResults.status,
        responseBytes: supportedResults.responseBytes,
        responseDigest: supportedResults.responseDigest,
      })
      .from(supportedIntents)
      .innerJoin(supportedRecoveries, eq(supportedRecoveries.id, supportedIntents.recoveryId))
      .leftJoin(supportedResults, eq(supportedResults.intentId, supportedIntents.id))
      .where(
        and(
          eq(supportedIntents.runId, runId),
          eq(supportedIntents.kind, 'read'),
          eq(supportedRecoveries.kind, 'settle_not_made'),
        ),
      )
      .orderBy(asc(supportedIntents.sequence)),
  )
}

/** The stock items the operator said aren't what a create made, each time they answered for it. */
export function selectRuledOutStock(
  client: Pool | PoolClient,
  runId: string,
  operationKey: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ ruledOutPks: supportedRecoveries.ruledOutPks })
      .from(supportedRecoveries)
      .where(
        and(
          eq(supportedRecoveries.runId, runId),
          eq(supportedRecoveries.operationKey, operationKey),
          eq(supportedRecoveries.kind, 'settle_not_made'),
        ),
      ),
  )
}

/** The requests and replies a check kept, by intent. */
export function selectCheckReplies(client: Pool | PoolClient, intentIds: string[]) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        intentId: supportedIntents.id,
        requestBytes: supportedIntents.requestBytes,
        requestDigest: supportedIntents.requestDigest,
        status: supportedResults.status,
        responseBytes: supportedResults.responseBytes,
        responseDigest: supportedResults.responseDigest,
      })
      .from(supportedIntents)
      .innerJoin(supportedResults, eq(supportedResults.intentId, supportedIntents.id))
      .where(inArray(supportedIntents.id, intentIds)),
  )
}

/** The reads and receipts the run's own preparation kept, all made before the run was approved. */
export function selectPreparationReads(client: Pool | PoolClient, runId: string) {
  return client.query<{
    intent_bytes: Buffer
    intent_digest: Buffer
    receipt_bytes: Buffer
    receipt_digest: Buffer
  }>(
    `SELECT i.intent_bytes, i.intent_digest, r.receipt_bytes, r.receipt_digest
     FROM public.executor_run run
     JOIN public.executor_approval a ON a.id=run.approval_id
     JOIN public.manual_preparation p ON p.id=a.preparation_id
     JOIN public.manual_list_read_intent i ON i.prepare_command_id=p.prepare_command_id
     JOIN public.manual_list_read_result r ON r.intent_id=i.id
     WHERE run.id=$1 AND r.outcome='found'`,
    [runId],
  )
}

/**
 * Which of `pks` another effect on the target has, among effects of `kinds`, which make records of
 * one model: the record its reply or check named, or one the operator kept as found.
 */
export function selectTakenRecords(
  client: Pool | PoolClient,
  scope: { targetId: string; runId: string; operationKey: string; kinds: string[] },
  pks: string[],
) {
  return client.query<{ pk: string }>(
    `SELECT taken.pk FROM unnest($5::text[]) AS taken(pk)
     WHERE EXISTS (
       SELECT 1 FROM public.executor_supported_operation o
       JOIN public.executor_run r ON r.id=o.run_id
       WHERE r.target_id=$1 AND o.kind=ANY($4) AND NOT (o.run_id=$2 AND o.operation_key=$3)
         AND (EXISTS (SELECT 1 FROM public.executor_supported_effect e
                      WHERE e.run_id=o.run_id AND e.operation_key=o.operation_key
                        AND taken.pk=ANY(e.remote_pks))
           OR EXISTS (SELECT 1 FROM public.executor_supported_assessment s
                      LEFT JOIN public.executor_supported_conflict c
                        ON c.intent_id=s.intent_id AND c.reason='record_kept_as_found'
                      WHERE s.run_id=o.run_id AND s.operation_key=o.operation_key
                        AND s.remote_pk=taken.pk
                        AND (s.outcome='matches' OR c.intent_id IS NOT NULL))))
     OR ('create_stock'=ANY($4) AND EXISTS (
       SELECT 1 FROM public.executor_effect e JOIN public.executor_run r ON r.id=e.run_id
       WHERE r.target_id=$1 AND e.remote_pk=taken.pk))`,
    [scope.targetId, scope.runId, scope.operationKey, scope.kinds, pks],
  )
}
