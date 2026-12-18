import type { Pool } from 'pg'
import { DISPATCH_QUEUE, RECOVERY_KIND, recoveryWorkflowId } from '#/review/recovery-command.ts'
import { publishManualRun } from '#/review/events.service.ts'
import type { DBOSClient } from '@dbos-inc/dbos-sdk'
import { canonical, strictJson } from '@invimport/contracts/json'
import { database, transaction } from '#/db/database.ts'
import {
  lockWorkflowDispatch,
  setDispatchState,
  selectUndeliveredDispatches,
  settleDispatch,
  settleRunningDispatch,
} from '#/review/dispatches.repository.ts'
import { verifyBytes } from '#/db/authority.ts'
import { loadRun, snapshot } from '#/execution/authority.service.ts'
import { startApply } from '#/execution/supervisor.ts'
import {
  verificationOnlySelection,
  verifyEarlierRun,
} from '#/execution/verification-entry.service.ts'
import { cutoverWriterRefusal } from '#/execution/cutover-policy.service.ts'
import { requireDesignatedWriter } from '#/execution/designation.service.ts'
import type { TargetProfile } from '#/inventory/transport.ts'
import { deliverCommand } from '#/workers/delivery.service.ts'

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

/** A resumed scheduler step is inspection-only once a dispatch was claimed.
 * Only a new explicit original-run recovery selection can authorize further attempts.
 * `send` is the identity read's transport seam, for controlled tests only.
 */
export async function executeManualDispatch(
  pool: Pool,
  config: ManualRunnerConfig,
  workflowId: string,
  payload: unknown,
  send?: typeof fetch,
) {
  // Before the dispatch is claimed, so a changed writer leaves it queued.
  await requireDesignatedWriter(pool, config.deploymentId, config.profile, send)
  const retained = await transaction(pool, async (client) => {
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
    if (config.verifyOnly && row.state === 'queued' && !verificationOnly) {
      await settleDispatch(client, row, 'interrupted', 'verification_only_runner')
      await publishManualRun(client, row.run_id)
      return { launch: false as const, runId: row.run_id, dispatchId: row.id, recoveryIds }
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
      return { launch: false as const, runId: row.run_id, dispatchId: row.id, recoveryIds }
    }
    await setDispatchState(client, row, 'running')
    await publishManualRun(client, row.run_id)
    return { launch: true as const, runId: row.run_id, dispatchId: row.id, recoveryIds, readOnly }
  })
  if (!retained.launch) {
    return snapshot(pool, retained.runId)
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
    return result
  } catch (error) {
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
