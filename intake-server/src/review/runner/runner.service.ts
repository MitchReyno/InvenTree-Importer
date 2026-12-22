import type { Pool, PoolClient } from 'pg'
import { DISPATCH_QUEUE, RECOVERY_KIND, recoveryWorkflowId } from '#/review/recovery-command.ts'
import { publishManualRun } from '#/review/events.service.ts'
import type { DBOSClient } from '@dbos-inc/dbos-sdk'
import { canonical, strictJson } from '@invimport/contracts/json'
import { database, transaction } from '#/db/database.ts'
import {
  claimDispatch,
  lockWorkflowDispatch,
  noteDispatchWait,
  selectUndeliveredDispatches,
  settleDispatch,
  settleRunningDispatch,
} from '#/review/dispatches.repository.ts'
import { verifyBytes } from '#/db/authority.ts'
import {
  loadRun,
  snapshot,
  type RunAuthority,
  type StockSnapshot,
} from '#/execution/authority.service.ts'
import { settleRun } from '#/execution/apply.service.ts'
import { startApply } from '#/execution/supervisor.ts'
import {
  verificationOnlySelection,
  verifyEarlierRun,
} from '#/execution/verification-entry.service.ts'
import { cutoverWriterRefusal } from '#/execution/cutover-policy.service.ts'
import { requireDesignatedWriter } from '#/execution/designation.service.ts'
import type { TargetProfile } from '#/inventory/transport.ts'
import { deliverCommand } from '#/workers/delivery.service.ts'
import {
  isWriterWait,
  waitReason,
  type DispatchAttempt,
  type DispatchWait,
} from './dispatch-wait.ts'

export interface ManualRunnerConfig {
  runnerDatabaseUrl: string
  schedulerDatabaseUrl: string
  applyDatabaseUrl: string
  gateRoot: string
  deploymentId: string
  mediaBlobRoot?: string
  profile: TargetProfile
  /**
   * A verify-only runner for an earlier build after the effects switch: it serves verification
   * dispatches through the read-only entry point and never launches a writer.
   */
  verifyOnly?: true
}

/** Dispatches one delivery pass sends at most. */
const DISPATCHES_PER_PASS = 10

/** One bounded delivery pass. Scheduler ACK grants no physical ownership or new approved scope. */
export async function dispatchManualCommands(
  pool: Pool,
  scheduler: DBOSClient,
  config: ManualRunnerConfig,
) {
  const result = await selectUndeliveredDispatches(pool, config, DISPATCHES_PER_PASS)
  for (const row of result) {
    await deliverCommand(pool, scheduler, row.command_id)
  }
  return result.length
}

/**
 * One attempt at a dispatch, run as a durable step. A resumed step is inspection-only once the
 * dispatch was claimed; only a new explicit original-run recovery selection authorizes further
 * attempts. Before the claim, a failure that can pass leaves the dispatch queued and returns
 * `waiting`, so the workflow tries again later; nothing is launched while it fails.
 * `checkWriter` is the designated writer's identity check, replaceable only by controlled tests.
 */
export async function attemptManualDispatch(
  pool: Pool,
  config: ManualRunnerConfig,
  workflowId: string,
  payload: unknown,
  checkWriter: () => Promise<void> = () =>
    requireDesignatedWriter(pool, config.deploymentId, config.profile),
): Promise<DispatchAttempt<StockSnapshot>> {
  const writerWait = await writerWaitReason(checkWriter)
  let retained: Retained
  try {
    retained = await transaction(pool, (client) =>
      retainDispatch(client, config, workflowId, payload, writerWait),
    )
  } catch (error) {
    if (waitReason(error) === 'database_unavailable') {
      return { kind: 'waiting', reason: 'database_unavailable' }
    }
    throw error
  }
  if (retained.kind === 'waiting') {
    return { kind: 'waiting', reason: retained.reason }
  }
  if (!retained.launch) {
    return { kind: 'decided', result: await snapshot(pool, retained.runId) }
  }
  try {
    const result = retained.readOnly
      ? await verifyInProcess(config, retained.runId, retained.recoveryIds)
      : await superviseApply(config, retained.runId, retained.recoveryIds)
    await transaction(pool, async (client) => {
      const changed = await settleRunningDispatch(client, retained, 'finished', null)
      if (changed.rowCount) {
        await publishManualRun(client, retained.runId)
      }
    })
    return { kind: 'decided', result }
  } catch (error) {
    // TODO(#1154): a database lost here leaves the dispatch running and its workflow in ERROR.
    await transaction(pool, async (client) => {
      const changed = await settleRunningDispatch(
        client,
        retained,
        'interrupted',
        'original_run_inspection_required',
      )
      if (changed.rowCount) {
        await publishManualRun(client, retained.runId)
      }
    })
    throw new Error('apply_interrupted_inspect_original_run', { cause: error })
  }
}

/**
 * One attempt that refuses rather than waits: the reason a dispatch would wait is thrown. For
 * callers outside the runner's workflow, such as tests that drive a dispatch directly.
 * `send` is the identity read's transport seam, for controlled tests only.
 */
export async function executeManualDispatch(
  pool: Pool,
  config: ManualRunnerConfig,
  workflowId: string,
  payload: unknown,
  send?: typeof fetch,
) {
  const outcome = await attemptManualDispatch(pool, config, workflowId, payload, () =>
    requireDesignatedWriter(pool, config.deploymentId, config.profile, send),
  )
  if (outcome.kind === 'waiting') {
    throw new Error(outcome.reason)
  }
  return outcome.result
}

/** The writer check's wait reason, or `null` once it passes; a permanent refusal is thrown. */
async function writerWaitReason(checkWriter: () => Promise<void>) {
  try {
    await checkWriter()
    return null
  } catch (error) {
    const reason = waitReason(error)
    if (!reason) {
      throw error
    }
    return reason
  }
}

type Retained =
  | { kind: 'waiting'; reason: DispatchWait }
  | { kind: 'retained'; launch: false; runId: string; dispatchId: string; recoveryIds: string[] }
  | {
      kind: 'retained'
      launch: true
      runId: string
      dispatchId: string
      recoveryIds: string[]
      readOnly: boolean
    }

/** Under the dispatch row's lock: refuses, settles, waits or claims the dispatch. */
async function retainDispatch(
  client: PoolClient,
  config: ManualRunnerConfig,
  workflowId: string,
  payload: unknown,
  writerWait: DispatchWait | null,
): Promise<Retained> {
  const result = await lockWorkflowDispatch(client, workflowId)
  const row = result[0]
  if (!row) {
    throw new Error('manual_dispatch_authority_missing')
  }
  verifyBytes(row.payload_bytes, row.payload_digest)
  verifyBytes(row.recovery_bytes, row.recovery_digest)
  const authority = await loadRun(client, row.run_id)
  if (
    row.command_actor !== row.actor_id ||
    row.actor_id !== authority.actorId ||
    row.target_id !== config.profile.targetId ||
    row.target_context_id !== config.profile.contextId ||
    authority.plan.deploymentId !== config.deploymentId ||
    row.handler_version !== authority.plan.build ||
    row.queue_name !== DISPATCH_QUEUE ||
    canonical(payload) !== row.payload_bytes.toString('utf8')
  ) {
    throw new Error('manual_dispatch_binding_mismatch')
  }
  const recovery: unknown = strictJson(row.recovery_bytes.toString('utf8'))
  if (!Array.isArray(recovery) || recovery.some((value) => typeof value !== 'string')) {
    throw new Error('manual_dispatch_binding_mismatch')
  }
  const recoveryIds = recovery as string[]
  const approvalDigest = authority.planDigest
  const expected = recoveryIds.length
    ? {
        runId: row.run_id,
        approvalId: authority.approvalId,
        planDigest: approvalDigest,
        dispatchId: row.id,
        recoveryIds,
      }
    : { runId: row.run_id, approvalId: authority.approvalId, planDigest: approvalDigest }
  if (
    canonical(expected) !== row.payload_bytes.toString('utf8') ||
    (recoveryIds.length
      ? row.kind !== RECOVERY_KIND || row.workflow_id !== recoveryWorkflowId(row.id)
      : row.kind !== 'apply' || row.command_id !== authority.commandId)
  ) {
    throw new Error('manual_dispatch_binding_mismatch')
  }
  const original = await snapshot(client, row.run_id)
  const verificationOnly = await verificationOnlySelection(
    client,
    row.run_id,
    authority.plan,
    recoveryIds,
  )
  // Once the target has switched, an earlier run's verification runs read-only in this process,
  // whichever runner holds the workflow; the choice is made under the dispatch row's lock.
  const switched = (await cutoverWriterRefusal(client, authority.plan)) === 'earlier_build_fenced'
  if (config.verifyOnly && !switched) {
    // Before the switch the earlier runner still serves every dispatch, writes included.
    throw new Error('verification_only_runner_not_switched')
  }
  const readOnly = config.verifyOnly || (row.state === 'queued' && verificationOnly && switched)
  const retained = { kind: 'retained' as const, runId: row.run_id, dispatchId: row.id, recoveryIds }
  if (config.verifyOnly && row.state === 'queued' && !verificationOnly) {
    await settleDispatch(client, row, 'interrupted', 'verification_only_runner')
    await publishManualRun(client, row.run_id)
    return { ...retained, launch: false }
  }
  if (
    row.state !== 'queued' ||
    (!verificationOnly && original.state === 'recovery_required') ||
    (!verificationOnly && original.state === 'settled_complete')
  ) {
    if (row.state === 'running') {
      await settleDispatch(
        client,
        row,
        original.state === 'settled_complete' ? 'finished' : 'interrupted',
        original.state === 'settled_complete' ? null : 'original_run_inspection_required',
      )
      await publishManualRun(client, row.run_id)
    }
    return { ...retained, launch: false }
  }
  if (writerWait) {
    if (isCancelledStart(original, recoveryIds)) {
      // Apply would send nothing for it, so it settles as apply would, without the writer.
      await releaseCancelledStart(config, authority)
      await settleDispatch(client, row, 'finished', null)
      await publishManualRun(client, row.run_id)
      return { ...retained, launch: false }
    }
    // A database lost during the check is not recorded: the next attempt checks again.
    if (isWriterWait(writerWait)) {
      const noted = await noteDispatchWait(client, row, writerWait)
      if (noted.rowCount) {
        await publishManualRun(client, row.run_id)
      }
    }
    return { kind: 'waiting', reason: writerWait }
  }
  await claimDispatch(client, row, 'running')
  await publishManualRun(client, row.run_id)
  return { ...retained, launch: true, readOnly }
}

/** A start whose run was cancelled before it sent anything: apply has nothing left to send. */
function isCancelledStart(original: StockSnapshot, recoveryIds: string[]) {
  return (
    recoveryIds.length === 0 &&
    original.cancellationRequested &&
    original.state === 'settled_incomplete'
  )
}

/** Releases the run's source guard as apply does once a run settles, with apply's own role. */
async function releaseCancelledStart(config: ManualRunnerConfig, authority: RunAuthority) {
  const db = database(config.applyDatabaseUrl)
  try {
    await settleRun(db.pool, authority)
  } finally {
    await db.close()
  }
}

async function superviseApply(config: ManualRunnerConfig, runId: string, recoveryIds: string[]) {
  const supervised = await startApply({
    databaseUrl: config.applyDatabaseUrl,
    gateRoot: config.gateRoot,
    runId,
    profile: config.profile,
    mediaBlobRoot: config.mediaBlobRoot,
    recoveryIds,
  })
  return supervised.completed
}

/** No physical child or writer claim: the read-only entry point runs in this process. */
async function verifyInProcess(config: ManualRunnerConfig, runId: string, recoveryIds: string[]) {
  const db = database(config.applyDatabaseUrl)
  try {
    return await verifyEarlierRun(
      { pool: db.pool, profile: config.profile, stopped: () => false },
      runId,
      recoveryIds,
    )
  } finally {
    await db.close()
  }
}
