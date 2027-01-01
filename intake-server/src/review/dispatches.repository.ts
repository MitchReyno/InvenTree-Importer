import type { Pool, PoolClient } from 'pg'
import { and, desc, eq, exists, gt, isNull, sql } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { sha256 } from '#/digest.ts'
import { commands, outbox } from '#/db/schema.ts'
import { executorCancels, executorRuns } from '#/execution/schema.ts'
import {
  manualApprovals,
  manualDispatches,
  manualPreparations,
  manualPrepareCommands,
  manualRuns,
} from './schema.ts'

type Actor = { actorId: string }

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

export function selectLatestDispatchState(client: PoolClient, runId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        sequence: manualDispatches.sequence,
        state: manualDispatches.state,
        safeCode: manualDispatches.safeCode,
        recoveryBytes: manualDispatches.recoveryBytes,
      })
      .from(manualDispatches)
      .where(eq(manualDispatches.runId, runId))
      .orderBy(desc(manualDispatches.sequence))
      .limit(1),
  )
}

/** Joined: up to `limit` undelivered dispatches of the runner's deployment and target context. */
export function selectUndeliveredDispatches(
  pool: Pool,
  config: { deploymentId: string; profile: { targetId: string; contextId: string } },
  limit: number,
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
      .limit(limit),
  )
}

/** Joined: a dispatch of the runner's deployment and context that is queued and can be delivered. */
export function selectWaitingDispatch(
  pool: Pool,
  config: { deploymentId: string; profile: { targetId: string; contextId: string } },
) {
  return executeDatabaseQuery(
    queryDatabase(pool)
      .select({ id: manualDispatches.id })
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
          eq(manualDispatches.state, 'queued'),
          isNull(outbox.conflictCode),
        ),
      )
      .limit(1),
  )
}

/**
 * Joined: up to `limit` queued dispatches of the runner's deployment and context whose run has a
 * cancellation, after `after` in sequence order. Only these can be revoked, so others never fill
 * a page.
 */
export function selectCancelledQueuedDispatches(
  pool: Pool,
  config: { deploymentId: string; profile: { targetId: string; contextId: string } },
  after: bigint,
  limit: number,
) {
  return executeDatabaseQuery(
    queryDatabase(pool)
      .select({
        id: manualDispatches.id,
        command_id: manualDispatches.commandId,
        sequence: manualDispatches.sequence,
      })
      .from(manualDispatches)
      .innerJoin(manualRuns, eq(manualRuns.id, manualDispatches.runId))
      .innerJoin(manualApprovals, eq(manualApprovals.id, manualRuns.approvalId))
      .innerJoin(manualPreparations, eq(manualPreparations.id, manualApprovals.preparationId))
      .innerJoin(
        manualPrepareCommands,
        eq(manualPrepareCommands.id, manualPreparations.prepareCommandId),
      )
      .where(
        and(
          eq(manualPrepareCommands.deploymentId, config.deploymentId),
          eq(manualPrepareCommands.targetId, config.profile.targetId),
          eq(manualPrepareCommands.contextId, config.profile.contextId),
          eq(manualDispatches.state, 'queued'),
          gt(manualDispatches.sequence, after),
          exists(
            queryDatabase(pool)
              .select({ id: executorCancels.id })
              .from(executorCancels)
              .where(eq(executorCancels.runId, manualDispatches.runId)),
          ),
        ),
      )
      .orderBy(manualDispatches.sequence)
      .limit(limit),
  )
}

/**
 * Serialises a run's dispatch decisions (claim, revoke) with its cancellations and recovery
 * selections. Every holder takes it first, before the target's lock and the dispatch row's; the
 * runner cannot lock the run row.
 */
export function lockRunDispatchDecision(client: PoolClient, runId: string) {
  return client.query(
    "SELECT pg_advisory_xact_lock(hashtextextended('manual-dispatch:' || $1, 0))",
    [runId],
  )
}

/** Joined: reads the dispatch of a workflow's command with the command, without locking it. */
export function selectWorkflowDispatch(client: PoolClient, workflowId: string) {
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
      .where(eq(commands.workflowId, workflowId)),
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

/** Settles a dispatch the runner will not launch. */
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

/** Claims a queued dispatch for launch; a reason it was waiting no longer applies. */
export function claimDispatch(client: PoolClient, row: { id: string }, state: 'running') {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(manualDispatches)
      .set({ state, safeCode: null })
      .where(eq(manualDispatches.id, row.id)),
  )
}

/**
 * Records why a queued dispatch is waiting, only when the reason changed, so a repeated wait
 * does not bump the run's revision.
 */
export function noteDispatchWait(client: PoolClient, row: { id: string }, reason: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(manualDispatches)
      .set({ safeCode: reason })
      .where(
        and(
          eq(manualDispatches.id, row.id),
          eq(manualDispatches.state, 'queued'),
          sql`${manualDispatches.safeCode} IS DISTINCT FROM ${reason}`,
        ),
      ),
  )
}

/** Settles the dispatch only while it is still running. */
export function settleRunningDispatch(
  client: PoolClient,
  retained: { dispatchId: string },
  state: 'finished' | 'interrupted',
  safeCode: string | null,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(manualDispatches)
      .set({ state, safeCode })
      .where(
        and(eq(manualDispatches.id, retained.dispatchId), eq(manualDispatches.state, 'running')),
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
