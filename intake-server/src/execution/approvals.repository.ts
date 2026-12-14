import type { Pool, PoolClient } from 'pg'
import { eq } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { executorApprovals, executorRuns } from './schema.ts'
import type { ExecutablePlan } from './media-plan.ts'
import type { Reservation, RunAuthority } from './authority.service.ts'

export const approvalColumns = {
  id: executorApprovals.id,
  preparation_id: executorApprovals.preparationId,
  actor_id: executorApprovals.actorId,
  deployment_id: executorApprovals.deploymentId,
  target_id: executorApprovals.targetId,
  context_id: executorApprovals.contextId,
  source_id: executorApprovals.sourceId,
  original_key: executorApprovals.originalKey,
  plan_bytes: executorApprovals.planBytes,
  plan_digest: executorApprovals.planDigest,
}

export function selectPreparedApproval(
  client: PoolClient,
  input: Pick<Reservation, 'preparationId'>,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ ...approvalColumns, run_id: executorRuns.id, command_id: executorRuns.commandId })
      .from(executorApprovals)
      .innerJoin(executorRuns, eq(executorRuns.approvalId, executorApprovals.id))
      .where(eq(executorApprovals.preparationId, input.preparationId)),
  )
}

export function insertApproval(
  client: PoolClient,
  input: Reservation,
  plan: Pick<
    ExecutablePlan,
    'deploymentId' | 'targetId' | 'contextId' | 'sourceId' | 'originalSourceKey'
  >,
) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(executorApprovals).values({
      id: input.approvalId,
      preparationId: input.preparationId,
      actorId: input.actorId,
      deploymentId: plan.deploymentId,
      targetId: plan.targetId,
      contextId: plan.contextId,
      sourceId: plan.sourceId,
      originalKey: plan.originalSourceKey,
      planBytes: input.bytes,
      planDigest: input.digest,
    }),
  )
}

export function selectApprovalPlanDigest(pool: Pool, authority: Pick<RunAuthority, 'approvalId'>) {
  return executeDatabaseQuery(
    queryDatabase(pool)
      .select({ planDigest: executorApprovals.planDigest })
      .from(executorApprovals)
      .where(eq(executorApprovals.id, authority.approvalId)),
  )
}
