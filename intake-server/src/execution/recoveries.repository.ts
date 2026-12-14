import type { Pool, PoolClient } from 'pg'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { executorCancels, executorRecoveries } from './schema.ts'

export function insertCancel(client: PoolClient, runId: string, actorId: string) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(executorCancels).values({ runId, actorId }),
  )
}

export function selectCancels(client: Pool | PoolClient, runId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: executorCancels.id })
      .from(executorCancels)
      .where(eq(executorCancels.runId, runId)),
  )
}

export function selectCancelVersion(client: PoolClient, runId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ version: sql<string>`coalesce(max(${executorCancels.id}),0)::text` })
      .from(executorCancels)
      .where(eq(executorCancels.runId, runId)),
  )
}

export function insertStockRecovery(
  client: PoolClient,
  recoveryId: string,
  runId: string,
  operationKey: string,
  actorId: string,
  cancelVersion: string,
  intents: readonly unknown[],
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(executorRecoveries)
      .values({
        id: recoveryId,
        runId,
        operationKey,
        actorId,
        cancelVersion: BigInt(cancelVersion),
        kind: intents.length ? 'resume_no_effect' : 'resume_pending',
      }),
  )
}

export function selectRecoveryCancelVersion(
  client: PoolClient,
  recoveryId: string,
  runId: string,
  operation: { operationKey: string },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ cancelVersion: executorRecoveries.cancelVersion })
      .from(executorRecoveries)
      .where(
        and(
          eq(executorRecoveries.id, recoveryId),
          eq(executorRecoveries.runId, runId),
          eq(executorRecoveries.operationKey, operation.operationKey),
        ),
      ),
  )
}

export function selectStockRecoveries(pool: Pool, recoveryIds: readonly string[]) {
  return executeDatabaseQuery(
    queryDatabase(pool)
      .select({
        id: executorRecoveries.id,
        run_id: executorRecoveries.runId,
        operation_key: executorRecoveries.operationKey,
      })
      .from(executorRecoveries)
      .where(inArray(executorRecoveries.id, [...recoveryIds])),
  )
}
