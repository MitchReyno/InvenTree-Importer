import type { PoolClient } from 'pg'
import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { manualApprovals, manualPreparations, manualPrepareCommands, manualRuns } from './schema.ts'

type Actor = { actorId: string }
type Scope = { actorId: string; targetId: string; targetContextId: string }
type Preview = { id: string; batch_id: string }

export const runColumns = {
  id: manualRuns.id,
  batch_id: manualRuns.batchId,
  approval_id: manualRuns.approvalId,
  actor_id: manualRuns.actorId,
  stream_id: manualRuns.streamId,
  revision: sql<string>`${manualRuns.revision}::text`,
}

export function selectRunIdentity(client: PoolClient, config: Actor, runId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        ...runColumns,
        preparation_id: manualApprovals.preparationId,
        actor_id: manualApprovals.actorId,
        round_number: sql<string>`${manualApprovals.roundNumber}::text`,
        approved_at: manualApprovals.createdAt,
      })
      .from(manualRuns)
      .innerJoin(
        manualApprovals,
        and(
          eq(manualApprovals.id, manualRuns.approvalId),
          eq(manualApprovals.batchId, manualRuns.batchId),
        ),
      )
      .where(and(eq(manualRuns.id, runId), eq(manualApprovals.actorId, config.actorId))),
  )
}

/** The number of each of these runs' rounds in its batch, and when it was approved. */
export function selectRoundNumbers(client: PoolClient, runIds: string[]) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        run_id: manualRuns.id,
        round_number: sql<string>`${manualApprovals.roundNumber}::text`,
        approved_at: manualApprovals.createdAt,
      })
      .from(manualRuns)
      .innerJoin(manualApprovals, eq(manualApprovals.id, manualRuns.approvalId))
      .where(inArray(manualRuns.id, runIds)),
  )
}

/** The actor's approval of a preparation, if one was already recorded. */
export function selectPreparationApproval(
  client: PoolClient,
  preview: Pick<Preview, 'id'>,
  config: Actor,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: manualApprovals.id })
      .from(manualApprovals)
      .where(
        and(
          eq(manualApprovals.preparationId, preview.id),
          eq(manualApprovals.actorId, config.actorId),
        ),
      ),
  )
}

export function selectApprovalRun(client: PoolClient, approvalId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: manualRuns.id })
      .from(manualRuns)
      .where(eq(manualRuns.approvalId, approvalId)),
  )
}

/** How many approvals the batch has, as text. */
export function selectApprovalCount(client: PoolClient, preview: Preview) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ count: sql<string>`count(*)::text` })
      .from(manualApprovals)
      .where(eq(manualApprovals.batchId, preview.batch_id)),
  )
}

export function insertManualApproval(
  client: PoolClient,
  approved: { approvalId: string },
  preview: Preview,
  config: Actor,
  roundNumber: bigint,
) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(manualApprovals).values({
      id: approved.approvalId,
      batchId: preview.batch_id,
      preparationId: preview.id,
      actorId: config.actorId,
      roundNumber,
    }),
  )
}

export function insertManualRun(
  client: PoolClient,
  approved: { approvalId: string; runId: string },
  preview: Preview,
  config: Actor,
  capture: { streamId: string },
) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(manualRuns).values({
      id: approved.runId,
      batchId: preview.batch_id,
      approvalId: approved.approvalId,
      actorId: config.actorId,
      streamId: capture.streamId,
    }),
  )
}

/** The run's stream and batch, for its change event. */
export function selectRunStream(client: PoolClient, runId: string) {
  return client.query<{ stream_id: string; batch_id: string }>(
    'SELECT stream_id,batch_id FROM public.manual_run WHERE id=$1',
    [runId],
  )
}

/** Up to `limit` of the actor's runs in the configured target context. */
export function selectActivityRuns(client: PoolClient, config: Scope, limit: number) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: manualRuns.id })
      .from(manualRuns)
      .innerJoin(manualApprovals, eq(manualApprovals.id, manualRuns.approvalId))
      .innerJoin(manualPreparations, eq(manualPreparations.id, manualApprovals.preparationId))
      .innerJoin(
        manualPrepareCommands,
        eq(manualPrepareCommands.id, manualPreparations.prepareCommandId),
      )
      .where(
        and(
          eq(manualApprovals.actorId, config.actorId),
          eq(manualPrepareCommands.targetId, config.targetId),
          eq(manualPrepareCommands.contextId, config.targetContextId),
        ),
      )
      .orderBy(manualRuns.id)
      .limit(limit),
  )
}

/** Up to `limit` of the actor's runs in the configured target context, the given batch's first. */
export function selectHeaderRuns(
  client: PoolClient,
  config: Scope,
  limit: number,
  batchId?: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: manualRuns.id, batchId: manualRuns.batchId })
      .from(manualRuns)
      .innerJoin(manualApprovals, eq(manualApprovals.id, manualRuns.approvalId))
      .innerJoin(manualPreparations, eq(manualPreparations.id, manualApprovals.preparationId))
      .innerJoin(
        manualPrepareCommands,
        eq(manualPrepareCommands.id, manualPreparations.prepareCommandId),
      )
      .where(
        and(
          eq(manualApprovals.actorId, config.actorId),
          eq(manualPrepareCommands.targetId, config.targetId),
          eq(manualPrepareCommands.contextId, config.targetContextId),
        ),
      )
      .orderBy(
        desc(sql`CASE WHEN ${manualRuns.batchId} = ${batchId ?? null} THEN 1 ELSE 0 END`),
        manualRuns.id,
      )
      .limit(limit),
  )
}

/** The batch's runs in approval round order. */
export function selectBatchRuns(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: manualRuns.id })
      .from(manualRuns)
      .innerJoin(manualApprovals, eq(manualApprovals.id, manualRuns.approvalId))
      .where(eq(manualRuns.batchId, batchId))
      .orderBy(manualApprovals.roundNumber),
  )
}

/** The actor's latest approval round of the batch. */
export function selectLatestRoundRun(client: PoolClient, config: Actor, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: manualRuns.id })
      .from(manualRuns)
      .innerJoin(manualApprovals, eq(manualApprovals.id, manualRuns.approvalId))
      .where(and(eq(manualRuns.batchId, batchId), eq(manualApprovals.actorId, config.actorId)))
      .orderBy(desc(manualApprovals.roundNumber))
      .limit(1),
  )
}
