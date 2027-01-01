import type { Pool, PoolClient } from 'pg'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { executorCancels, supportedRecoveries } from './schema.ts'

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

/** The cancellation version each of a run's selected recoveries was recorded at. */
export function selectRecoverySelectionVersions(
  client: PoolClient,
  runId: string,
  recoveryIds: readonly string[],
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        id: supportedRecoveries.id,
        version: sql<string>`${supportedRecoveries.cancelVersion}::text`,
      })
      .from(supportedRecoveries)
      .where(
        and(
          eq(supportedRecoveries.runId, runId),
          inArray(supportedRecoveries.id, [...recoveryIds]),
        ),
      ),
  )
}
