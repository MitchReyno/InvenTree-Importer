import { sha256 } from '#/digest.ts'
import { insertCommand } from '#/db/command.repository.ts'
import { insertOutbox } from '#/db/outbox.repository.ts'
import { lockTarget } from '#/db/targets.repository.ts'
import { capabilityHeldBy } from './effects/effects-capability.ts'
import { claimsReader } from './claims.service.ts'
import { supportedStates } from './effects/effects-state.service.ts'
import { retainSupportedIndex, requireSupportedIndex } from './effects/effects-index.service.ts'
import type { PoolClient, Pool } from 'pg'
import { canonical, DecodeError } from '@invimport/contracts/json'
import { verifyBytes } from '#/db/authority.ts'
import { id } from './plan.ts'
import { decodeEffectsPlan, type EffectsPlan } from './effects/effects-plan.ts'
import {
  lockApprovedMedia,
  retainApprovedMediaPins,
  requireApprovedMediaPins,
} from '#/media/execution-pins.service.ts'
import { insertApproval, selectPreparedApproval } from './approvals.repository.ts'
import { selectDeploymentBinding } from './deployments.repository.ts'
import { insertPlanGuard, lockPlanGuard, lockRunGuard, reserveGuard } from './guards.repository.ts'
import { insertOperation, selectRunOperations } from './operations.repository.ts'
import { insertCancel, selectCancels } from './recoveries.repository.ts'
import { insertRun, lockRunRow, selectRunAuthority, selectSourceRuns } from './runs.repository.ts'
import {
  insertOriginalSource,
  selectApprovedSource,
  selectOriginalSourceKey,
} from './sources.repository.ts'
import { stockOf, type StockOutcome } from './stock-outcome.service.ts'
import { selectFirstSupportedIntent } from './effects/supported-journal.repository.ts'
import type { Reservation, RunAuthority } from './model.ts'
import { Refusal } from '#/errors/refusal.ts'
import { StoredDataDamaged } from '#/errors/stored-data-fault.ts'
/** The command an approved run queues, as the worker checks it. */
const APPLY_KIND = 'apply'
const APPLY_QUEUE = 'bench-apply'

function applyWorkflowId(runId: string) {
  return `stock:${runId}`
}

export type { Reservation, RunAuthority } from './model.ts'

/** Source owner invokes this ONLY with retained original capture/lineage authority.
 * No browser-supplied alias/new namespace is accepted as evidence of a fresh source.
 * Provision separately from the approval/apply roles; neither can enroll its own sources.
 */
export async function retainOriginalSource(
  client: PoolClient,
  input: { targetId: string; sourceId: string; originalSourceKey: string },
): Promise<void> {
  id(input.targetId)
  id(input.sourceId)
  id(input.originalSourceKey)
  await insertOriginalSource(client, input)
  const stored = (await selectOriginalSourceKey(client, input))[0]
  if (!stored || stored.original_key !== input.originalSourceKey) {
    throw new Error('original_source_binding_conflict')
  }
}

export async function checkDeployment(client: Pick<PoolClient, 'query'>, plan: EffectsPlan) {
  const result = await selectDeploymentBinding(client, plan)
  const row = result.rows[0]
  if (
    !row ||
    row.target_id !== plan.targetId ||
    row.context_id !== plan.contextId ||
    row.current_context_id !== plan.contextId ||
    row.profile !== deploymentProfile(row.capability) ||
    row.epoch !== plan.epoch ||
    row.build !== plan.build ||
    row.continuity !== plan.continuity ||
    row.capability !== plan.capability
  ) {
    throw new Refusal(409, 'deployment_binding_mismatch')
  }
  return row as { origin: string; epoch: string; id: string; profile: string }
}

/** A designated server's capability sits on a designated target; every other on an owned fake's. */
function deploymentProfile(capability: string) {
  return capabilityHeldBy(capability, 'designated-inventree')
    ? 'designated-inventree'
    : 'owned-disposable'
}

/** T04 calls inside its approval transaction AFTER current draft/review/actor checks.
 * This seam does not itself approve a draft, register a source, or commit the transaction.
 */
export async function reserveApprovedStock(
  client: PoolClient,
  input: Reservation,
): Promise<{ runId: string; commandId: string; approvalId: string }> {
  for (const key of ['approvalId', 'preparationId', 'runId', 'commandId', 'actorId'] as const) {
    id(input[key])
  }
  const plan = decodeEffectsPlan(input.bytes, input.digest)
  await lockTarget(client, plan.targetId)
  await checkDeployment(client, plan)
  const source = await selectApprovedSource(client, plan)
  if (!source.length) {
    throw new StoredDataDamaged('original_source_authority_missing')
  }
  await insertPlanGuard(client, plan)
  const guardRows = await lockPlanGuard(client, plan)
  const guard = guardRows[0]
  const prior = await selectPreparedApproval(client, input)
  if (prior.length) {
    const row = prior[0]
    verifyBytes(row.plan_bytes, row.plan_digest)
    if (row.actor_id !== input.actorId || !row.plan_bytes.equals(input.bytes)) {
      throw new Error('approval_payload_conflict')
    }
    await loadRun(client, row.run_id)
    return { runId: row.run_id, commandId: row.command_id, approvalId: row.id }
  }
  if (guard.active_run) {
    throw new Refusal(409, 'source_reserved')
  }
  // Never infer a clean source merely from its current guard pointer.
  const previousRuns = await selectSourceRuns(client, plan)
  for (const previous of previousRuns) {
    const state = (await snapshot(client, previous.id)).state
    if (state === 'recovery_required' || state === 'queued') {
      throw new Refusal(409, 'source_history_unsettled')
    }
  }
  // An approved contribution blocks even when its stock no longer exists, until its run is over
  // and certainly never made it.
  const claims = claimsReader(client)
  const lots = await claims.lots(
    plan.targetId,
    plan.operations.map((operation) => operation.contributionKey),
  )
  if ([...lots.values()].some((chain) => chain.live)) {
    throw new Refusal(409, 'original_contribution_already_approved')
  }
  const mediaBatchId = plan.mediaConfigured
    ? await lockApprovedMedia(client, input.actorId, plan)
    : null
  await insertApproval(client, input, plan)
  const payload = Buffer.from(
    canonical({
      runId: input.runId,
      approvalId: input.approvalId,
      planDigest: input.digest.toString('hex'),
    }),
  )
  await insertCommand(client, {
    id: input.commandId,
    actorId: input.actorId,
    targetId: plan.targetId,
    targetContextId: plan.contextId,
    kind: APPLY_KIND,
    handlerVersion: plan.build,
    workflowId: applyWorkflowId(input.runId),
    queueName: APPLY_QUEUE,
    payloadBytes: payload,
    payloadDigest: sha256(payload),
  })
  await insertOutbox(client, { commandId: input.commandId })
  await insertRun(client, input, plan)
  for (const operation of plan.operations) {
    const bytes = Buffer.from(canonical(operation))
    const replaces = lots.get(operation.contributionKey)?.last.runId ?? null
    await insertOperation(client, input, operation, plan, bytes, replaces)
  }
  await retainSupportedIndex(client, input.runId, plan, claims)
  if (plan.mediaConfigured) {
    if (!mediaBatchId) {
      throw new Error('media_source_authority_missing')
    }
    await retainApprovedMediaPins(client, input.approvalId, mediaBatchId, plan)
  }
  await reserveGuard(client, input, plan)
  return { runId: input.runId, commandId: input.commandId, approvalId: input.approvalId }
}

/** Every start/adopt and authorization rechecks ALL retained bindings, not just a run status. */
export async function loadRun(client: Pool | PoolClient, runId: string): Promise<RunAuthority> {
  id(runId)
  const result = await selectRunAuthority(client, runId)
  const row = result[0]
  if (!row) {
    throw new StoredDataDamaged('run_authority_missing')
  }
  const plan = decodeEffectsPlan(row.plan_bytes, row.plan_digest)
  await checkDeployment(client, plan)
  verifyBytes(row.payload_bytes, row.payload_digest)
  const expected = Buffer.from(
    canonical({ runId, approvalId: row.id, planDigest: row.plan_digest.toString('hex') }),
  )
  if (
    !row.payload_bytes.equals(expected) ||
    row.kind !== APPLY_KIND ||
    row.workflow_id !== applyWorkflowId(runId) ||
    row.queue_name !== APPLY_QUEUE ||
    row.handler_version !== plan.build ||
    row.command_actor !== row.actor_id ||
    row.command_target !== plan.targetId ||
    row.target_context_id !== plan.contextId ||
    row.target_id !== plan.targetId ||
    row.context_id !== plan.contextId ||
    row.source_id !== plan.sourceId ||
    row.original_key !== plan.originalSourceKey ||
    row.deployment_id !== plan.deploymentId
  ) {
    throw new DecodeError('command_authority_mismatch')
  }
  const operations = await selectRunOperations(client, runId)
  if (operations.length !== plan.operations.length) {
    throw new DecodeError('operation_authority_missing')
  }
  for (const operation of plan.operations) {
    const stored = operations.find((value) => value.operation_key === operation.operationKey)
    if (
      !stored ||
      stored.contribution_key !== operation.contributionKey ||
      stored.original_key !== plan.originalSourceKey ||
      stored.target_id !== plan.targetId
    ) {
      throw new DecodeError('operation_binding_mismatch')
    }
    verifyBytes(stored.request_bytes, stored.request_digest)
    if (!stored.request_bytes.equals(Buffer.from(canonical(operation)))) {
      throw new DecodeError('operation_bytes_mismatch')
    }
  }
  await requireSupportedIndex(client, runId, plan)
  await requireApprovedMediaPins(client, row.id, plan)
  return {
    runId,
    approvalId: row.id,
    commandId: row.command_id,
    actorId: row.actor_id,
    plan,
    planDigest: row.plan_digest.toString('hex'),
  }
}

export async function lockRun(client: PoolClient, runId: string): Promise<RunAuthority> {
  const authority = await loadRun(client, runId)
  await lockTarget(client, authority.plan.targetId)
  const guardRows = await lockRunGuard(client, authority)
  const guard = guardRows[0]
  if (!guard) {
    throw new Error('source_guard_missing')
  }
  if (guard.active_run && guard.active_run !== runId) {
    throw new Refusal(409, 'source_reserved')
  }
  await lockRunRow(client, runId)
  await loadRun(client, runId)
  return authority
}

export async function cancelRun(client: PoolClient, runId: string, actorId: string): Promise<void> {
  const authority = await lockRun(client, runId)
  if (authority.actorId !== actorId) {
    throw new Error('run_actor_mismatch')
  }
  await insertCancel(client, runId, actorId)
}

export interface StockSnapshot {
  runId: string
  state: 'queued' | 'settled_complete' | 'settled_incomplete' | 'recovery_required'
  confirmedStockIds: string[]
  attributedStockIds: string[]
  cancellationRequested: boolean
  operations: StockOutcome[]
}

export async function snapshot(client: Pool | PoolClient, runId: string): Promise<StockSnapshot> {
  const authority = await loadRun(client, runId)
  const states = await supportedStates(client, runId, authority.plan)
  const operations = stockOf(states)
  const hasRequests = (await selectFirstSupportedIntent(client, runId)).length
  const cancelled = (await selectCancels(client, runId)).length
  return {
    runId,
    cancellationRequested: Boolean(cancelled),
    operations,
    state: states.some((state) => state.certainty === 'unknown')
      ? 'recovery_required'
      : states.every((state) => state.certainty === 'confirmed')
        ? 'settled_complete'
        : hasRequests || cancelled
          ? 'settled_incomplete'
          : 'queued',
    confirmedStockIds: operations.flatMap((state) =>
      state.certainty === 'confirmed' && state.remotePk ? [state.remotePk] : [],
    ),
    attributedStockIds: states
      .filter((state) => state.kind === 'create_stock')
      .flatMap((state) => state.remotePks),
  }
}
