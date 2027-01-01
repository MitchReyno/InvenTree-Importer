import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm'
import type { PoolClient } from 'pg'
import { captureBatches } from '#/capture/schema.ts'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import type { Scope } from './model.ts'
import { agentBatchPauses } from './schema.ts'

const inScope = (config: Scope) =>
  and(
    eq(captureBatches.actorId, config.actorId),
    eq(captureBatches.targetId, config.targetId),
    eq(captureBatches.targetContextId, config.targetContextId),
  )

export function selectBatchPause(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ batchId: agentBatchPauses.batchId })
      .from(agentBatchPauses)
      .where(eq(agentBatchPauses.batchId, batchId)),
  )
}

export function selectPausedBatchIds(client: PoolClient, config: Scope, maxPauseBatches: number) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: agentBatchPauses.batchId })
      .from(agentBatchPauses)
      .innerJoin(captureBatches, eq(captureBatches.id, agentBatchPauses.batchId))
      .where(and(inScope(config), eq(captureBatches.archived, false)))
      .orderBy(asc(agentBatchPauses.batchId))
      .limit(maxPauseBatches),
  )
}

export function selectPausedAmong(client: PoolClient, batchIds: readonly string[]) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: agentBatchPauses.batchId })
      .from(agentBatchPauses)
      .where(inArray(agentBatchPauses.batchId, [...batchIds])),
  )
}

export function selectPausedBatches(
  client: PoolClient,
  config: Scope,
  openBatchId: string | null,
  limit: number,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ batch_id: captureBatches.id, title: captureBatches.title })
      .from(agentBatchPauses)
      .innerJoin(captureBatches, eq(captureBatches.id, agentBatchPauses.batchId))
      .where(and(inScope(config), eq(captureBatches.archived, false)))
      .orderBy(
        desc(sql`CASE WHEN ${captureBatches.id} = ${openBatchId} THEN 1 ELSE 0 END`),
        asc(captureBatches.id),
      )
      .limit(limit),
  )
}

export function insertBatchPauses(client: PoolClient, batchIds: string[], actorId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(agentBatchPauses)
      .values(batchIds.map((batchId) => ({ batchId, actorId })))
      .onConflictDoNothing(),
  )
}

export function deleteBatchPauses(client: PoolClient, batchIds: string[]) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .delete(agentBatchPauses)
      .where(inArray(agentBatchPauses.batchId, batchIds)),
  )
}
