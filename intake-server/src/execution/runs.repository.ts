import type { Pool, PoolClient } from 'pg'
import { and, asc, eq, inArray, ne, notInArray } from 'drizzle-orm'
import { sha256 } from '#/digest.ts'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { commands, outbox } from '#/db/schema.ts'
import { executorApprovals, executorDeployments, executorRuns, runRetirements } from './schema.ts'
import { approvalColumns } from './approvals.repository.ts'
import type { ExecutablePlan } from './media-plan.ts'
import type { Reservation } from './authority.service.ts'
import type { OriginalSource } from './source.service.ts'

type SourceKey = Pick<ExecutablePlan, 'targetId' | 'originalSourceKey'>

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

export function insertApplyCommand(
  client: PoolClient,
  input: Reservation,
  plan: Pick<ExecutablePlan, 'targetId' | 'contextId' | 'build'>,
  payload: Buffer,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(commands)
      .values({
        id: input.commandId,
        actorId: input.actorId,
        targetId: plan.targetId,
        targetContextId: plan.contextId,
        kind: 'apply',
        handlerVersion: plan.build,
        workflowId: `stock:${input.runId}`,
        queueName: 'bench-apply',
        payloadBytes: payload,
        payloadDigest: sha256(payload),
      }),
  )
}

export function insertApplyOutbox(client: PoolClient, input: Pick<Reservation, 'commandId'>) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(outbox).values({ commandId: input.commandId }),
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

export function selectEarlierRuns(client: PoolClient, targetId: string, build: string) {
  const retired = queryDatabase(client).select({ runId: runRetirements.runId }).from(runRetirements)
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: executorRuns.id })
      .from(executorRuns)
      .innerJoin(executorApprovals, eq(executorApprovals.id, executorRuns.approvalId))
      .innerJoin(executorDeployments, eq(executorDeployments.id, executorApprovals.deploymentId))
      .where(
        and(
          eq(executorRuns.targetId, targetId),
          ne(executorDeployments.build, build),
          notInArray(executorRuns.id, retired),
        ),
      )
      .orderBy(executorRuns.id),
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

export function selectTransferRunPlan(client: Pool | PoolClient, row: { runId: string }) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        plan_bytes: executorApprovals.planBytes,
        plan_digest: executorApprovals.planDigest,
      })
      .from(executorRuns)
      .innerJoin(executorApprovals, eq(executorApprovals.id, executorRuns.approvalId))
      .where(eq(executorRuns.id, row.runId)),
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
