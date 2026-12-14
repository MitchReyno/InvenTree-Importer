import type { Pool, PoolClient } from 'pg'
import { and, desc, eq, isNull, sql } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { sha256 } from '#/digest.ts'
import { commands, outbox } from '#/db/schema.ts'
import { executorRuns } from '#/execution/schema.ts'
import {
  manualApprovals,
  manualDispatches,
  manualPreparations,
  manualPrepareCommands,
  manualRuns,
} from './schema.ts'

type Actor = { actorId: string }
type Scope = { actorId: string; targetId: string; targetContextId: string }

export const dispatchColumns = {
  id: manualDispatches.id,
  sequence: sql<string>`${manualDispatches.sequence}::text`,
  run_id: manualDispatches.runId,
  actor_id: manualDispatches.actorId,
  command_id: manualDispatches.commandId,
  recovery_bytes: manualDispatches.recoveryBytes,
  recovery_digest: manualDispatches.recoveryDigest,
  state: manualDispatches.state,
  safe_code: manualDispatches.safeCode,
  created_at: manualDispatches.createdAt,
}

/** The dispatch of the run's original apply command, if it was started. */
export function selectCommandDispatch(client: PoolClient, authority: { commandId: string }) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: manualDispatches.id })
      .from(manualDispatches)
      .where(eq(manualDispatches.commandId, authority.commandId)),
  )
}

/** The dispatch of the run's original apply command, with an empty recovery selection. */
export function insertStartDispatch(
  client: PoolClient,
  id: string,
  runId: string,
  config: Actor,
  authority: { commandId: string },
  bytes: Buffer,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(manualDispatches)
      .values({
        id,
        runId,
        actorId: config.actorId,
        commandId: authority.commandId,
        recoveryBytes: bytes,
        recoveryDigest: sha256(bytes),
      }),
  )
}

/** A recovery command's dispatch, binding the selected recoveries. */
export function insertRecoveryDispatch(
  client: PoolClient,
  dispatchId: string,
  runId: string,
  config: Actor,
  commandId: string,
  recoveryBytes: Buffer,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(manualDispatches)
      .values({
        id: dispatchId,
        runId,
        actorId: config.actorId,
        commandId,
        recoveryBytes,
        recoveryDigest: sha256(recoveryBytes),
      }),
  )
}

/** Carry-over: a recovery dispatch's command, a `db` table write that waits for PR-I. */
export function insertRecoveryCommand(
  client: PoolClient,
  commandId: string,
  config: Scope,
  authority: { plan: { build: string } },
  dispatchId: string,
  bytes: Buffer,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(commands)
      .values({
        id: commandId,
        actorId: config.actorId,
        targetId: config.targetId,
        targetContextId: config.targetContextId,
        kind: 'recover',
        handlerVersion: authority.plan.build,
        workflowId: `manual-recovery:${dispatchId}`,
        queueName: 'bench-apply',
        payloadBytes: bytes,
        payloadDigest: sha256(bytes),
      }),
  )
}

/** Carry-over: the recovery command's outbox row, a `db` table write that waits for PR-I. */
export function insertRecoveryOutbox(client: PoolClient, commandId: string) {
  return executeDatabaseQuery(queryDatabase(client).insert(outbox).values({ commandId }))
}

export function selectLatestDispatchState(client: PoolClient, runId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ state: manualDispatches.state })
      .from(manualDispatches)
      .where(eq(manualDispatches.runId, runId))
      .orderBy(desc(manualDispatches.sequence))
      .limit(1),
  )
}

/** Joined: up to ten undelivered dispatches of the runner's deployment and target context. */
export function selectUndeliveredDispatches(
  pool: Pool,
  config: { deploymentId: string; profile: { targetId: string; contextId: string } },
) {
  return executeDatabaseQuery(
    queryDatabase(pool)
      .select({ command_id: manualDispatches.commandId })
      .from(manualDispatches)
      .innerJoin(manualRuns, eq(manualRuns.id, manualDispatches.runId))
      .innerJoin(manualApprovals, eq(manualApprovals.id, manualRuns.approvalId))
      .innerJoin(manualPreparations, eq(manualPreparations.id, manualApprovals.preparationId))
      .innerJoin(
        manualPrepareCommands,
        eq(manualPrepareCommands.id, manualPreparations.prepareCommandId),
      )
      .innerJoin(outbox, eq(outbox.commandId, manualDispatches.commandId))
      .where(
        and(
          eq(manualPrepareCommands.deploymentId, config.deploymentId),
          eq(manualPrepareCommands.targetId, config.profile.targetId),
          eq(manualPrepareCommands.contextId, config.profile.contextId),
          isNull(outbox.ackedAt),
          isNull(outbox.conflictCode),
        ),
      )
      .orderBy(manualDispatches.sequence)
      .limit(10),
  )
}

/** Joined: locks the dispatch of a workflow's command and reads it with the command. */
export function lockWorkflowDispatch(client: PoolClient, workflowId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        ...dispatchColumns,
        payload_bytes: commands.payloadBytes,
        payload_digest: commands.payloadDigest,
        command_actor: commands.actorId,
        target_id: commands.targetId,
        target_context_id: commands.targetContextId,
        kind: commands.kind,
        handler_version: commands.handlerVersion,
        queue_name: commands.queueName,
        workflow_id: commands.workflowId,
      })
      .from(manualDispatches)
      .innerJoin(commands, eq(commands.id, manualDispatches.commandId))
      .where(eq(commands.workflowId, workflowId))
      .for('update', { of: manualDispatches }),
  )
}

export function markDispatchVerificationOnly(client: PoolClient, row: { id: string }) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(manualDispatches)
      .set({ state: 'interrupted', safeCode: 'verification_only_runner' })
      .where(eq(manualDispatches.id, row.id)),
  )
}

/** Settles a running dispatch the runner will not launch again. */
export function settleDispatch(
  client: PoolClient,
  row: { id: string },
  state: 'finished' | 'interrupted',
  safeCode: string | null,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(manualDispatches)
      .set({
        state,
        safeCode,
      })
      .where(eq(manualDispatches.id, row.id)),
  )
}

export function markDispatchRunning(client: PoolClient, row: { id: string }) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(manualDispatches)
      .set({ state: 'running' })
      .where(eq(manualDispatches.id, row.id)),
  )
}

export function finishRunningDispatch(client: PoolClient, retained: { dispatchId: string }) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(manualDispatches)
      .set({ state: 'finished', safeCode: null })
      .where(
        and(
          eq(manualDispatches.id, retained.dispatchId),
          eq(manualDispatches.state, 'running'),
        ),
      ),
  )
}

export function interruptRunningDispatch(client: PoolClient, retained: { dispatchId: string }) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(manualDispatches)
      .set({ state: 'interrupted', safeCode: 'original_run_inspection_required' })
      .where(
        and(
          eq(manualDispatches.id, retained.dispatchId),
          eq(manualDispatches.state, 'running'),
        ),
      ),
  )
}

/**
 * Joined: shares every dispatch row of the target's runs, so a runner moving one to running waits
 * for the switch, or the switch waits for it.
 */
export function shareTargetDispatches(client: PoolClient, targetId: string) {
  return client.query(
    `SELECT d.id FROM manual_dispatch d JOIN executor_run r ON r.id=d.run_id
     WHERE r.target_id=$1 FOR SHARE OF d`,
    [targetId],
  )
}

/** Joined: each target run's latest dispatch. */
export function selectLatestTargetDispatches(client: PoolClient, targetId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .selectDistinctOn([manualDispatches.runId], {
        runId: manualDispatches.runId,
        state: manualDispatches.state,
        recoveryBytes: manualDispatches.recoveryBytes,
        recoveryDigest: manualDispatches.recoveryDigest,
      })
      .from(manualDispatches)
      .innerJoin(executorRuns, eq(executorRuns.id, manualDispatches.runId))
      .where(eq(executorRuns.targetId, targetId))
      .orderBy(manualDispatches.runId, desc(manualDispatches.sequence)),
  )
}
