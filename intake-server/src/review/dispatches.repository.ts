import type { Pool, PoolClient } from 'pg'
import { and, desc, eq, exists, gt, notExists, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { sha256 } from '#/digest.ts'
import { commands } from '#/db/schema.ts'
import { executorCancels } from '#/execution/schema.ts'
import {
  manualApprovals,
  manualDispatches,
  manualPreparations,
  manualPrepareCommands,
  manualRuns,
} from './schema.ts'

type Actor = { actorId: string }

/** A run's other dispatches, beside the one a query is about. */
const later = alias(manualDispatches, 'later')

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

type RunnerScope = { deploymentId: string; profile: { targetId: string; contextId: string } }

/** Joined: the runner's deployment and target context's dispatches in `state`, oldest first. */
function selectDispatchesIn(
  client: Pool | PoolClient,
  config: RunnerScope,
  state: 'queued' | 'running',
) {
  return queryDatabase(client)
    .select({
      id: manualDispatches.id,
      runId: manualDispatches.runId,
      workflowId: commands.workflowId,
      payloadBytes: commands.payloadBytes,
    })
    .from(manualDispatches)
    .innerJoin(commands, eq(commands.id, manualDispatches.commandId))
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
        eq(manualDispatches.state, state),
      ),
    )
    .orderBy(manualDispatches.sequence)
}

/** The next dispatch the runner would take, if any is queued. */
export function selectWaitingDispatch(client: Pool | PoolClient, config: RunnerScope) {
  return executeDatabaseQuery(selectDispatchesIn(client, config, 'queued').limit(1))
}

/** The dispatches a runner claimed and has not settled. */
export function selectClaimedDispatches(client: Pool | PoolClient, config: RunnerScope) {
  return executeDatabaseQuery(selectDispatchesIn(client, config, 'running'))
}

/** Joined: the state of a workflow's dispatch, as an attempt at it begins. */
export function selectWorkflowDispatchState(client: Pool | PoolClient, workflowId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ state: manualDispatches.state })
      .from(manualDispatches)
      .innerJoin(commands, eq(commands.id, manualDispatches.commandId))
      .where(eq(commands.workflowId, workflowId)),
  )
}

/** Whether the dispatch is still claimed, as an apply child asks before it sends anything. */
export async function dispatchRunning(pool: Pool, id: string) {
  const rows = await executeDatabaseQuery(
    queryDatabase(pool)
      .select({ state: manualDispatches.state })
      .from(manualDispatches)
      .where(eq(manualDispatches.id, id)),
  )
  return rows[0]?.state === 'running'
}

const dispatchById = (client: PoolClient, id: string) =>
  queryDatabase(client)
    .select({
      id: manualDispatches.id,
      runId: manualDispatches.runId,
      sequence: manualDispatches.sequence,
      state: manualDispatches.state,
      recoveryBytes: manualDispatches.recoveryBytes,
    })
    .from(manualDispatches)
    .where(eq(manualDispatches.id, id))

/** One dispatch without its command, which may be what was refused. */
export function selectDispatch(client: PoolClient, id: string) {
  return executeDatabaseQuery(dispatchById(client, id))
}

export function lockDispatch(client: PoolClient, id: string) {
  return executeDatabaseQuery(dispatchById(client, id).for('update'))
}

/**
 * Joined: up to `limit` dispatches of the runner's deployment and context whose run has a
 * cancellation, after `after` in sequence order: queued ones, and interrupted ones that are their
 * run's latest. Only these can be revoked, so others never fill a page.
 */
export function selectCancelledDispatches(
  pool: Pool,
  config: RunnerScope,
  after: bigint,
  limit: number,
) {
  return executeDatabaseQuery(
    queryDatabase(pool)
      .select({
        id: manualDispatches.id,
        command_id: manualDispatches.commandId,
        sequence: manualDispatches.sequence,
        state: manualDispatches.state,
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
          or(
            eq(manualDispatches.state, 'queued'),
            and(
              eq(manualDispatches.state, 'interrupted'),
              notExists(
                queryDatabase(pool)
                  .select({ id: later.id })
                  .from(later)
                  .where(
                    and(
                      eq(later.runId, manualDispatches.runId),
                      gt(later.sequence, manualDispatches.sequence),
                    ),
                  ),
              ),
            ),
          ),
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
export function noteDispatchWait(client: PoolClient, row: { id: string }, reason: string | null) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(manualDispatches)
      .set({ safeCode: reason })
      .where(
        and(
          eq(manualDispatches.id, row.id),
          eq(manualDispatches.state, 'queued'),
          sql`${manualDispatches.safeCode} IS DISTINCT FROM ${reason}::text`,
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
