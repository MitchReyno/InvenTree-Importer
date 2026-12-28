import type { Pool, PoolClient } from 'pg'
import { and, eq, inArray } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { supportedRecoveries, type SupportedRecoveryKind } from '#/execution/schema.ts'

export function insertSupportedRecovery(
  client: PoolClient,
  id: string,
  runId: string,
  key: string,
  actorId: string,
  version: string,
  kind: SupportedRecoveryKind,
  named: { remotePk: string | null; ruledOutPks: string[] | null },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(supportedRecoveries)
      .values({
        id,
        runId,
        operationKey: key,
        actorId,
        cancelVersion: BigInt(version),
        kind,
        ...named,
      }),
  )
}

export function selectSupportedRecoveryKinds(client: PoolClient, runId: string, ids: string[]) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ operationKey: supportedRecoveries.operationKey, kind: supportedRecoveries.kind })
      .from(supportedRecoveries)
      .where(and(eq(supportedRecoveries.runId, runId), inArray(supportedRecoveries.id, ids))),
  )
}

export function selectSupportedRecoveries(pool: Pool, recoveryIds: readonly string[]) {
  return executeDatabaseQuery(
    queryDatabase(pool)
      .select()
      .from(supportedRecoveries)
      .where(inArray(supportedRecoveries.id, [...recoveryIds])),
  )
}

export function selectRunSupportedRecoveryKinds(
  pool: Pool,
  runId: string,
  recoveryIds: readonly string[],
) {
  return executeDatabaseQuery(
    queryDatabase(pool)
      .select({ kind: supportedRecoveries.kind })
      .from(supportedRecoveries)
      .where(
        and(
          eq(supportedRecoveries.runId, runId),
          inArray(supportedRecoveries.id, [...recoveryIds]),
        ),
      ),
  )
}

/** The records the operator named for a run's lost creates. */
export function selectNamedRecords(client: Pool | PoolClient, runId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        operationKey: supportedRecoveries.operationKey,
        remotePk: supportedRecoveries.remotePk,
      })
      .from(supportedRecoveries)
      .where(
        and(eq(supportedRecoveries.runId, runId), eq(supportedRecoveries.kind, 'name_record')),
      ),
  )
}
