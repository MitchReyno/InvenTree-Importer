import { isEffectsPlan } from './effects/effects-plan.ts'
import { isRealServerVersion } from './effects/effects-version.ts'
import { sha256 } from '#/digest.ts'
import { insertCommand } from '#/db/command.repository.ts'
import { insertOutbox } from '#/db/outbox.repository.ts'
import { lockTarget } from '#/db/targets.repository.ts'
import { capabilityHeldBy } from './effects/effects-capability.ts'
import { cancellationVersion } from './cancellation.service.ts'
import { stockIndexBytes } from './effects/effects-output.service.ts'
import { supportedStates, type SupportedState } from './effects/effects-state.service.ts'
import { retainSupportedIndex, requireSupportedIndex } from './effects/effects-index.service.ts'
import { canonical as canonicalStock } from '@invimport/contracts/json'
import { randomUUID } from 'node:crypto'
import type { PoolClient, Pool } from 'pg'
import { canonical } from '@invimport/contracts/json'
import { verifyBytes } from '#/db/authority.ts'
import { stockBytes, id } from './plan.ts'
import { decodeExecutablePlan, type ExecutablePlan } from './media-plan.ts'
import { attachmentStates, type AttachmentState } from './attachments/attachment-state.service.ts'
import {
  lockApprovedMedia,
  retainApprovedMediaPins,
  requireApprovedMediaPins,
} from '#/media/execution-pins.service.ts'
import {
  retainAttachmentIndex,
  requireAttachmentIndex,
} from './attachments/attachment-index.service.ts'
import { requireApprovalBuild, requireEarlierWriteOpen } from './cutover-policy.service.ts'
import { insertApproval, selectPreparedApproval } from './approvals.repository.ts'
import { selectDeploymentBinding, selectDeploymentCapability } from './deployments.repository.ts'
import {
  claimGuardForRun,
  insertPlanGuard,
  lockPlanGuard,
  lockRunGuard,
  reserveGuard,
} from './guards.repository.ts'
import {
  insertOperation,
  selectApprovedContributions,
  selectRunOperations,
} from './operations.repository.ts'
import { insertCancel, insertStockRecovery, selectCancels } from './recoveries.repository.ts'
import { insertRun, lockRunRow, selectRunAuthority, selectSourceRuns } from './runs.repository.ts'
import {
  insertOriginalSource,
  selectApprovedSource,
  selectOriginalSourceKey,
} from './sources.repository.ts'
import {
  selectFirstStockIntent,
  selectStockCreateEffects,
  selectStockCreates,
} from './stock-journal.repository.ts'
import { selectFirstSupportedIntent } from './effects/supported-journal.repository.ts'
import type { Reservation, RunAuthority } from './model.ts'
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

export async function checkDeployment(client: Pick<PoolClient, 'query'>, plan: ExecutablePlan) {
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
    throw new Error('deployment_binding_mismatch')
  }
  return row as { origin: string; epoch: string; id: string; profile: string }
}

/** A designated server's capability sits on a designated target; every other on an owned fake's. */
function deploymentProfile(capability: string) {
  return capabilityHeldBy(capability, 'designated-inventree')
    ? 'designated-inventree'
    : 'owned-disposable'
}

/** A designated server runs only real-server versions: an earlier plan naming its deployment is unsupported. */
async function refuseEarlierPlanOnDesignated(client: PoolClient, plan: ExecutablePlan) {
  const row = (await selectDeploymentCapability(client, plan)).rows[0]
  if (
    row &&
    capabilityHeldBy(row.capability, 'designated-inventree') &&
    !isRealServerVersion(plan.version)
  ) {
    throw new Error('unsupported_capability')
  }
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
  const plan = decodeExecutablePlan(input.bytes, input.digest)
  await lockTarget(client, plan.targetId)
  await refuseEarlierPlanOnDesignated(client, plan)
  await checkDeployment(client, plan)
  const source = await selectApprovedSource(client, plan)
  if (!source.length) {
    throw new Error('original_source_authority_missing')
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
  // An approval that already committed replays above; a new earlier-build one meets the fence.
  await requireApprovalBuild(client, plan)
  if (guard.active_run) {
    throw new Error('source_reserved')
  }
  // Never infer a clean source merely from its current guard pointer.
  const previousRuns = await selectSourceRuns(client, plan)
  for (const previous of previousRuns) {
    const state = (await snapshot(client, previous.id)).state
    if (state === 'recovery_required' || state === 'queued') {
      throw new Error('source_history_unsettled')
    }
  }
  // A previous approved contribution blocks even when its stock no longer exists.
  const history = await selectApprovedContributions(client, plan)
  if (history.length) {
    throw new Error('original_contribution_already_approved')
  }
  const mediaBatchId =
    plan.version === 'bench-media-plan/1' || (isEffectsPlan(plan) && plan.mediaConfigured)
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
    const bytes = stockIndexBytes(operation, stockBytes, canonicalStock)
    await insertOperation(client, input, operation, plan, bytes)
  }
  if (isEffectsPlan(plan)) {
    await retainSupportedIndex(client, input.runId, plan)
  }
  if (plan.version !== 'bench-stock-plan/1') {
    await retainAttachmentIndex(client, input.runId, plan)
    if (!mediaBatchId && (plan.version === 'bench-media-plan/1' || plan.mediaConfigured)) {
      throw new Error('media_source_authority_missing')
    }
    if (mediaBatchId) {
      await retainApprovedMediaPins(client, input.approvalId, mediaBatchId, plan)
    }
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
    throw new Error('run_authority_missing')
  }
  const plan = decodeExecutablePlan(row.plan_bytes, row.plan_digest)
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
    throw new Error('command_authority_mismatch')
  }
  const operations = await selectRunOperations(client, runId)
  if (operations.length !== plan.operations.length) {
    throw new Error('operation_authority_missing')
  }
  for (const operation of plan.operations) {
    const stored = operations.find((value) => value.operation_key === operation.operationKey)
    if (
      !stored ||
      stored.contribution_key !== operation.contributionKey ||
      stored.original_key !== plan.originalSourceKey ||
      stored.target_id !== plan.targetId
    ) {
      throw new Error('operation_binding_mismatch')
    }
    verifyBytes(stored.request_bytes, stored.request_digest)
    if (!stored.request_bytes.equals(stockIndexBytes(operation, stockBytes, canonicalStock))) {
      throw new Error('operation_bytes_mismatch')
    }
  }
  if (isEffectsPlan(plan)) {
    await requireSupportedIndex(client, runId, plan)
  }
  await requireAttachmentIndex(client, runId, plan)
  if (plan.version !== 'bench-stock-plan/1') {
    await requireApprovedMediaPins(client, row.id, plan)
  }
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
    throw new Error('source_reserved')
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

export async function selectRecovery(
  client: PoolClient,
  runId: string,
  operationKey: string,
  actorId: string,
): Promise<string> {
  const authority = await lockRun(client, runId)
  if (
    authority.actorId !== actorId ||
    !authority.plan.operations.some((value) => value.operationKey === operationKey)
  ) {
    throw new Error('recovery_scope_mismatch')
  }
  await requireEarlierWriteOpen(client, authority.plan)
  // Unknown sibling creates retain the SAME guard too; selecting another untouched
  // operation cannot be used to sneak additional creates past unresolved history.
  if ((await snapshot(client, runId)).state === 'recovery_required') {
    throw new Error('create_not_recoverable')
  }
  const intents = await selectStockCreates(client, runId, operationKey)
  if (intents.some((row) => row.outcome !== 'proven_not_sent' || row.certainty !== 'none')) {
    throw new Error('create_not_recoverable')
  }
  const recoveryId = randomUUID()
  const cancelVersion = await cancellationVersion(client, runId)
  await insertStockRecovery(
    client,
    recoveryId,
    runId,
    operationKey,
    actorId,
    cancelVersion,
    intents.length ? 'resume_no_effect' : 'resume_pending',
  )
  await claimGuardForRun(client, runId, authority)
  return recoveryId
}

export interface StockSnapshot {
  runId: string
  state: 'queued' | 'settled_complete' | 'settled_incomplete' | 'recovery_required'
  confirmedStockIds: string[]
  attributedStockIds: string[]
  cancellationRequested: boolean
  attachments: AttachmentState[]
  operations: StockOutcome[]
}

/** What became of one approved stock line, and the item it made or was kept as. */
interface StockOutcome {
  operationKey: string
  certainty: 'confirmed' | 'unknown' | 'none'
  remotePk: string | null
}

const stockOf = (states: readonly SupportedState[]): StockOutcome[] =>
  states
    .filter((state) => state.kind === 'create_stock')
    .map((state) => ({
      operationKey: state.operationKey,
      certainty: state.certainty,
      remotePk: state.remotePks.length === 1 ? state.remotePks[0] : null,
    }))

/** The same for a plan from before effects plans, whose stock has its own journal. */
async function journalledStock(
  client: Pool | PoolClient,
  runId: string,
  plan: ExecutablePlan,
): Promise<StockOutcome[]> {
  const effects = await selectStockCreateEffects(client, runId)
  return plan.operations.map((operation) => {
    const rows = effects.filter((value) => value.operation_key === operation.operationKey)
    const confirmed = rows.find((value) => value.certainty === 'confirmed')
    const certainty: 'confirmed' | 'unknown' | 'none' = rows.some(
      (value) => !value.certainty || value.certainty === 'unknown',
    )
      ? 'unknown'
      : confirmed
        ? 'confirmed'
        : 'none'
    return {
      operationKey: operation.operationKey,
      certainty,
      remotePk: confirmed?.remote_pk ?? rows.find((value) => value.remote_pk)?.remote_pk ?? null,
    }
  })
}

/**
 * What became of each stock line of a run, for a reader that only reports it: the run's deployment
 * and command aren't checked, so nothing may be sent on this alone.
 */
export async function approvedStock(client: PoolClient, runId: string) {
  const [row] = await selectRunAuthority(client, runId)
  if (!row) {
    throw new Error('run_authority_missing')
  }
  const plan = decodeExecutablePlan(row.plan_bytes, row.plan_digest)
  return isEffectsPlan(plan)
    ? stockOf(await supportedStates(client, runId, plan))
    : journalledStock(client, runId, plan)
}

export async function snapshot(client: Pool | PoolClient, runId: string): Promise<StockSnapshot> {
  const authority = await loadRun(client, runId)
  if (isEffectsPlan(authority.plan)) {
    const states = await supportedStates(client, runId, authority.plan)
    const operations = stockOf(states)
    const attachments = await attachmentStates(client, runId, authority.plan, operations)
    const supportedRequests = await selectFirstSupportedIntent(client, runId)
    const hasRequests = supportedRequests.length
    const cancelled = (await selectCancels(client, runId)).length
    return {
      runId,
      cancellationRequested: Boolean(cancelled),
      attachments,
      operations,
      state: [...states, ...attachments].some((state) => state.certainty === 'unknown')
        ? 'recovery_required'
        : [...states, ...attachments].every((state) => state.certainty === 'confirmed')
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
  const operations = await journalledStock(client, runId, authority.plan)
  const attachments = await attachmentStates(client, runId, authority.plan, operations)
  const cancelled = (await selectCancels(client, runId)).length
  const hasRequests = (await selectFirstStockIntent(client, runId)).length
  return {
    runId,
    cancellationRequested: Boolean(cancelled),
    attachments,
    state: [...operations, ...attachments].some((value) => value.certainty === 'unknown')
      ? 'recovery_required'
      : [...operations, ...attachments].every((value) => value.certainty === 'confirmed')
        ? 'settled_complete'
        : cancelled || hasRequests
          ? 'settled_incomplete'
          : 'queued',
    confirmedStockIds: operations.flatMap((value) =>
      value.certainty === 'confirmed' && value.remotePk ? [value.remotePk] : [],
    ),
    attributedStockIds: operations.flatMap((value) => (value.remotePk ? [value.remotePk] : [])),
    operations,
  }
}
