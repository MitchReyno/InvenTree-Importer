import type { EffectsPlan } from './effects/effects-plan.ts'
import type { Pool, PoolClient } from 'pg'
import { and, asc, eq, inArray, ne } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { commands } from '#/db/schema.ts'
import { executorApprovals, executorRuns } from './schema.ts'
import { approvalColumns } from './approvals.repository.ts'
import type { OriginalSource, Reservation } from './model.ts'

type SourceKey = Pick<EffectsPlan, 'targetId' | 'originalSourceKey'>

export function selectSourceRuns(client: PoolClient, plan: SourceKey) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: executorRuns.id })
      .from(executorRuns)
      .where(
        and(
          eq(executorRuns.targetId, plan.targetId),
          eq(executorRuns.originalKey, plan.originalSourceKey),
        ),
      ),
  )
}

export function insertRun(client: PoolClient, input: Reservation, plan: SourceKey) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(executorRuns).values({
      id: input.runId,
      approvalId: input.approvalId,
      commandId: input.commandId,
      targetId: plan.targetId,
      originalKey: plan.originalSourceKey,
    }),
  )
}

export function selectRunAuthority(client: Pool | PoolClient, runId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        ...approvalColumns,
        command_id: executorRuns.commandId,
        payload_bytes: commands.payloadBytes,
        payload_digest: commands.payloadDigest,
        handler_version: commands.handlerVersion,
        command_actor: commands.actorId,
        command_target: commands.targetId,
        target_context_id: commands.targetContextId,
        kind: commands.kind,
        workflow_id: commands.workflowId,
        queue_name: commands.queueName,
      })
      .from(executorRuns)
      .innerJoin(executorApprovals, eq(executorApprovals.id, executorRuns.approvalId))
      .innerJoin(commands, eq(commands.id, executorRuns.commandId))
      .where(eq(executorRuns.id, runId)),
  )
}

export function lockRunRow(client: PoolClient, runId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: executorRuns.id })
      .from(executorRuns)
      .where(eq(executorRuns.id, runId))
      .for('update'),
  )
}

export function selectCommandRun(pool: Pool, commandId: string) {
  return executeDatabaseQuery(
    queryDatabase(pool)
      .select({ id: executorRuns.id })
      .from(executorRuns)
      .where(eq(executorRuns.commandId, commandId)),
  )
}

export function selectSourceRunHistory(client: PoolClient, source: OriginalSource) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: executorRuns.id })
      .from(executorRuns)
      .where(
        and(
          eq(executorRuns.targetId, source.targetId),
          eq(executorRuns.originalKey, source.originalSourceKey),
        ),
      )
      .orderBy(asc(executorRuns.id)),
  )
}

export function selectOtherSourceRuns(
  client: PoolClient,
  authority: { plan: SourceKey },
  runId: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: executorRuns.id })
      .from(executorRuns)
      .where(
        and(
          eq(executorRuns.targetId, authority.plan.targetId),
          eq(executorRuns.originalKey, authority.plan.originalSourceKey),
          ne(executorRuns.id, runId),
        ),
      ),
  )
}

export function selectPriorPartRunPlan(client: Pool | PoolClient, prior: { runId: string }) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        plan_bytes: executorApprovals.planBytes,
        plan_digest: executorApprovals.planDigest,
      })
      .from(executorRuns)
      .innerJoin(executorApprovals, eq(executorApprovals.id, executorRuns.approvalId))
      .where(eq(executorRuns.id, prior.runId)),
  )
}

export function selectRunPlan(client: Pool | PoolClient, runId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ bytes: executorApprovals.planBytes, digest: executorApprovals.planDigest })
      .from(executorRuns)
      .innerJoin(executorApprovals, eq(executorApprovals.id, executorRuns.approvalId))
      .where(eq(executorRuns.id, runId)),
  )
}

export function selectReadableRuns(
  client: PoolClient,
  config: { actorId: string; targetContextId: string },
  runIds: readonly string[],
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: executorRuns.id })
      .from(executorRuns)
      .innerJoin(executorApprovals, eq(executorApprovals.id, executorRuns.approvalId))
      .where(
        and(
          inArray(executorRuns.id, [...new Set(runIds)]),
          eq(executorApprovals.actorId, config.actorId),
          eq(executorApprovals.contextId, config.targetContextId),
        ),
      ),
  )
}
