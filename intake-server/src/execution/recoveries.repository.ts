import type { Pool, PoolClient } from 'pg'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import {
  executorAttachmentRecoveries,
  executorCancels,
  executorRecoveries,
  supportedRecoveries,
} from './schema.ts'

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
      .select({ version: sql<string | null>`max(${executorCancels.id})::text` })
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
  kind: 'resume_no_effect' | 'resume_pending',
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
        kind,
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

/** The cancellation version each of a run's selected recoveries was recorded at, of every kind. */
export function selectRecoverySelectionVersions(
  client: PoolClient,
  runId: string,
  recoveryIds: readonly string[],
) {
  const ids = [...recoveryIds]
  const orm = queryDatabase(client)
  return executeDatabaseQuery(
    orm
      .select({
        id: executorRecoveries.id,
        version: sql<string>`${executorRecoveries.cancelVersion}::text`,
      })
      .from(executorRecoveries)
      .where(and(eq(executorRecoveries.runId, runId), inArray(executorRecoveries.id, ids)))
      .unionAll(
        orm
          .select({
            id: executorAttachmentRecoveries.id,
            version: sql<string>`${executorAttachmentRecoveries.cancelVersion}::text`,
          })
          .from(executorAttachmentRecoveries)
          .where(
            and(
              eq(executorAttachmentRecoveries.runId, runId),
              inArray(executorAttachmentRecoveries.id, ids),
            ),
          ),
      )
      .unionAll(
        orm
          .select({
            id: supportedRecoveries.id,
            version: sql<string>`${supportedRecoveries.cancelVersion}::text`,
          })
          .from(supportedRecoveries)
          .where(and(eq(supportedRecoveries.runId, runId), inArray(supportedRecoveries.id, ids))),
      ),
  )
}
