import { DRAINED_PROFILE, drainFenceSet, notParked } from '#/agents/vm-drain.ts'
import { workerRunsColumn } from './worker-profiles.ts'
import { claimOrder } from './slots.ts'
import { and, asc, eq, gt, inArray, notExists, notInArray, sql } from 'drizzle-orm'
import { deliverableInboxItem } from '#/agents/tools/inbox.ts'
import type { DBOSClient } from '@dbos-inc/dbos-sdk'
import type { Pool } from 'pg'
import { validate, type ProcessingCommandV5Dto } from '@invimport/contracts'
import { strictJson } from '@invimport/contracts/json'
import { executeDatabaseQuery, queryDatabase, transaction } from '#/db/database.ts'
import { verifyBytes } from '#/db/authority.ts'
import { commands } from '#/db/schema.ts'
import { captureBatches } from '#/capture/schema.ts'
import type { ProcessingConfig } from '#/processing/attempts.ts'
import { fail } from '#/processing/model.ts'
import { processingAttempts, processingJobs } from '#/processing/schema.ts'
import { attemptNotHeld } from '#/processing/match/held.ts'
import { lotGroupOf } from '#/processing/lot-groups.ts'
import { crashLimitSql } from './crash-limit.ts'
import { resumeOwed } from './lot-delivery.ts'
import { sessionCommandQueue, sessionHandlerVersion } from '#/processing/session-policy.ts'
import {
  agentBatchPauses,
  agentSessionCursors,
  agentSessionInbox,
  agentSessions,
} from '#/agents/schema.ts'
import {
  queueSessionResume,
  runSessionTurn,
  settleCancelledIdleSessions,
  type SessionRunnerDeps,
} from './session-runner.ts'

export const SESSION_RESUME_WORKFLOW = 'sessionResume'

/**
 * Runs a session command delivered by the scheduler. The retained command row, not the
 * delivered payload, is the authority: queue, handler, account binding and exact bytes.
 */
export async function executeSessionCommand(
  deps: SessionRunnerDeps,
  workflowId: string,
  payload: unknown,
  signal: AbortSignal,
) {
  validate('ProcessingCommandV5', payload)
  const command = payload as ProcessingCommandV5Dto
  const rows = await executeDatabaseQuery(
    queryDatabase(deps.pool)
      .select({
        workflowId: commands.workflowId,
        queueName: commands.queueName,
        handlerVersion: commands.handlerVersion,
        actorId: commands.actorId,
        targetId: commands.targetId,
        targetContextId: commands.targetContextId,
        payloadBytes: commands.payloadBytes,
        payloadDigest: commands.payloadDigest,
        attemptId: processingAttempts.id,
      })
      .from(commands)
      .innerJoin(processingAttempts, eq(processingAttempts.commandId, commands.id))
      .where(eq(commands.id, command.command_id)),
  )
  const row = rows[0]
  const config = deps.config
  if (
    !row ||
    row.workflowId !== workflowId ||
    row.queueName !== sessionCommandQueue ||
    row.handlerVersion !== sessionHandlerVersion ||
    row.actorId !== config.actorId ||
    row.targetId !== config.targetId ||
    row.targetContextId !== config.targetContextId ||
    row.attemptId !== command.attempt_id
  ) {
    fail('session_command_binding_invalid', 422)
  }
  verifyBytes(row.payloadBytes, row.payloadDigest)
  if (JSON.stringify(strictJson(row.payloadBytes.toString('utf8'))) !== JSON.stringify(payload)) {
    fail('session_command_binding_invalid', 422)
  }
  return runSessionTurn(deps, command.attempt_id, signal)
}

const LIVE_WORKFLOW = new Set(['PENDING', 'ENQUEUED'])
const WAKE_BUCKET_MS = 60_000

async function liveWorkflow(scheduler: DBOSClient, workflowID: string) {
  const status = await scheduler.getWorkflow(workflowID)
  return status ? LIVE_WORKFLOW.has(status.status) : undefined
}

/** How many waiting lineages, and how many groups, one sweep pass wakes at most. */
const WAKE_PAGE = 20

/**
 * Failures that mean another writer held the wake's rows: a deadlock, a serialization conflict, the
 * wake's own lock timeout, or a statement timeout. The transaction rolled back whole.
 */
const CONTENDED = new Set(['40P01', '40001', '55P03', '57014'])

/**
 * Queues one lineage's session if it is owed a turn. A wake that lost to another writer's locks
 * rolled back whole and changed nothing, so it is logged and left for the next sweep, and the sweep
 * goes on with the other lineages. Any other failure ends the sweep: it says the wake itself or
 * the database is broken, which the next lineage would meet too.
 */
async function wakeLineage(pool: Pool, lineageId: string) {
  try {
    await transaction(pool, (client) => queueSessionResume(client, lineageId))
  } catch (error) {
    const code = (error as { code?: unknown }).code
    if (typeof code !== 'string' || !CONTENDED.has(code)) {
      throw error
    }
    process.stderr.write(
      `${JSON.stringify({ event: 'session_wake_contended', lineage_id: lineageId, code })}\n`,
    )
  }
}

/**
 * Makes sure every session that has work to do has a live workflow. Sessions waiting, finished
 * or interrupted with inbox items after their cursor are re-queued, except a crash-limited one
 * (`crashLimitSql`), which waits for Start fresh; queued sessions with no live
 * workflow (a turn that settled to queued, a crash between commit and enqueue, a workflow that
 * ended without claiming) get a fresh one. A duplicate run is harmless: only one claim of a
 * queued session can move it to running.
 */
export async function wakePendingSessions(
  pool: Pool,
  config: ProcessingConfig,
  scheduler: DBOSClient,
  limit = WAKE_SCAN_LIMIT,
) {
  const db = queryDatabase(pool)
  // A paused batch's sessions are neither resumed nor woken until Resume.
  const notPaused = notExists(
    db
      .select({ batchId: agentBatchPauses.batchId })
      .from(agentBatchPauses)
      .where(eq(agentBatchPauses.batchId, processingAttempts.batchId)),
  )
  const scope = and(
    eq(commands.actorId, config.actorId),
    eq(commands.targetId, config.targetId),
    eq(commands.targetContextId, config.targetContextId),
  )
  const waiting = await executeDatabaseQuery(
    db
      .selectDistinct({ lineageId: agentSessions.sessionLineageId })
      .from(agentSessions)
      .innerJoin(processingAttempts, eq(processingAttempts.id, agentSessions.attemptId))
      .innerJoin(commands, eq(commands.id, processingAttempts.commandId))
      .innerJoin(captureBatches, eq(captureBatches.id, processingAttempts.batchId))
      .innerJoin(
        agentSessionInbox,
        eq(agentSessionInbox.sessionLineageId, agentSessions.sessionLineageId),
      )
      .where(
        and(
          scope,
          eq(captureBatches.archived, false),
          notPaused,
          // Only a lineage's latest session can be resumed; a lot group's below.
          sql`NOT EXISTS (SELECT 1 FROM public.processing_lot_group g WHERE g.attempt_id = ${processingAttempts.id})`,
          sql`${processingAttempts.number} = (SELECT max(latest.number) FROM ${processingAttempts} latest WHERE latest.job_id = ${processingAttempts.jobId})`,
          inArray(agentSessions.sessionState, ['waiting_input', 'finished', 'interrupted']),
          // A crash-limited session waits for Start fresh; it takes no place in this page.
          sql`NOT ${sql.raw(crashLimitSql('agent_session'))}`,
          gt(
            agentSessionInbox.seq,
            sql`COALESCE((SELECT ${agentSessionCursors.ackedSeq} FROM ${agentSessionCursors} WHERE ${agentSessionCursors.sessionLineageId} = ${agentSessions.sessionLineageId}), 0)`,
          ),
          // A withdrawn item wakes nothing.
          deliverableInboxItem(),
        ),
      )
      .orderBy(asc(agentSessions.sessionLineageId))
      .limit(WAKE_PAGE),
  )
  // Idle sessions owed a turn in a mode they acknowledged, whatever their inbox holds.
  const owed = await pool.query<{ lineage_id: string }>(
    `SELECT DISTINCT s.session_lineage_id AS lineage_id
     FROM public.processing_attempt_mode m
     JOIN public.agent_session s ON s.attempt_id=m.attempt_id
     JOIN public.processing_attempt a ON a.id=m.attempt_id
     JOIN public.command c ON c.id=a.command_id
     JOIN public.capture_batch b ON b.id=a.batch_id
     WHERE EXISTS (SELECT 1 FROM public.processing_attempt_lot l
                   JOIN public.processing_job j ON j.id=l.job_id AND j.current_attempt_id=a.id
                   WHERE l.attempt_id=a.id AND l.state='active')
       AND m.applied AND NOT m.continued
       AND a.state NOT IN ('superseded','cancelled','failed')
       AND c.actor_id=$1 AND c.target_id=$2 AND c.target_context_id=$3 AND NOT b.archived
       AND s.session_state IN ('waiting_input','finished','interrupted')
       AND NOT EXISTS (SELECT 1 FROM public.agent_batch_pause p WHERE p.batch_id=a.batch_id)
     ORDER BY 1`,
    [config.actorId, config.targetId, config.targetContextId],
  )
  const lineages = new Set([
    ...waiting.flatMap(({ lineageId }) => (lineageId ? [lineageId] : [])),
    ...owed.rows.map((row) => row.lineage_id),
    ...(await pendingGroups(pool, config)),
  ])
  await settleCancelledIdleSessions(pool, config)
  for (const lineageId of [...lineages].sort()) {
    await wakeLineage(pool, lineageId)
  }
  const queued = await wakeCandidates(pool, config, limit)
  let woken = 0
  for (const session of queued) {
    // A first turn not yet delivered or still waiting belongs to its command workflow.
    if (session.turnCount === 0n && (await liveWorkflow(scheduler, session.workflowId)) !== false) {
      continue
    }
    // One wake per minute at most: a queued workflow waits at most 30 seconds for a slot, so a
    // live one is always in this bucket or the previous one.
    const bucket = Math.floor(Date.now() / WAKE_BUCKET_MS)

    const id = (at: number) => `resume:${session.attemptId}:${session.turnCount}:${at}`

    if (
      (await liveWorkflow(scheduler, id(bucket))) ||
      (await liveWorkflow(scheduler, id(bucket - 1)))
    ) {
      continue
    }
    if ((await liveWorkflow(scheduler, id(bucket))) === false) {
      continue
    }
    const workflowID = id(bucket)
    try {
      await scheduler.enqueue(
        {
          workflowID,
          workflowName: SESSION_RESUME_WORKFLOW,
          queueName: sessionCommandQueue,
          appVersion: sessionHandlerVersion,
        },
        session.attemptId,
      )
    } catch (error) {
      if ((await liveWorkflow(scheduler, workflowID)) === undefined) {
        throw error
      }
    }
    woken += 1
  }
  return woken
}

/** How many queued sessions one sweep reads. */
export const WAKE_SCAN_LIMIT = 50

/**
 * The queued sessions a sweep considers waking, in the order slot claims start them. During the
 * drain it reads them in `claimOrder` among work this worker can claim, so no claim it wakes waits
 * on a session past the limit; otherwise oldest first.
 */
// TODO(#753): without the fence this reads oldest first and counts other profiles' work.
export async function wakeCandidates(
  pool: Pool,
  config: ProcessingConfig,
  limit = WAKE_SCAN_LIMIT,
) {
  const db = queryDatabase(pool)
  const drain = config.profileId === DRAINED_PROFILE && (await drainFenceSet(pool, config.actorId))
  return executeDatabaseQuery(
    db
      .select({
        attemptId: agentSessions.attemptId,
        lineageId: agentSessions.sessionLineageId,
        turnCount: agentSessions.turnCount,
        workflowId: commands.workflowId,
      })
      .from(agentSessions)
      .innerJoin(processingAttempts, eq(processingAttempts.id, agentSessions.attemptId))
      .innerJoin(commands, eq(commands.id, processingAttempts.commandId))
      .innerJoin(captureBatches, eq(captureBatches.id, processingAttempts.batchId))
      .innerJoin(processingJobs, eq(processingJobs.id, processingAttempts.jobId))
      .where(
        and(
          eq(captureBatches.archived, false),
          // A paused batch's sessions are not woken until Resume.
          notExists(
            db
              .select({ batchId: agentBatchPauses.batchId })
              .from(agentBatchPauses)
              .where(eq(agentBatchPauses.batchId, processingAttempts.batchId)),
          ),
          eq(commands.actorId, config.actorId),
          eq(commands.targetId, config.targetId),
          eq(commands.targetContextId, config.targetContextId),
          eq(agentSessions.sessionState, 'queued'),
          notInArray(processingAttempts.state, ['cancelled', 'superseded']),
          // A parked attempt never runs again.
          notParked(agentSessions.attemptId),
          drain ? workerRunsColumn(config.profileId, processingAttempts.profileId) : undefined,
          // A lot stage Match holds would only wait at its claim; it takes no place in this scan.
          // A lot group takes one while any of its lots is not held.
          attemptNotHeld(db),
        ),
      )
      .orderBy(
        ...(drain ? claimOrder() : [asc(agentSessions.queuedSince), asc(agentSessions.attemptId)]),
      )
      .limit(limit),
  )
}

/**
 * Idle lot-group sessions with something to do: an item on the group's lineage or on a lot it can
 * work on now. A held lot's items don't count, unless its `match` item ends the wait, and a
 * crash-limited group's don't either (`resumeOwed`).
 */
async function pendingGroups(pool: Pool, config: ProcessingConfig) {
  const idle = await pool.query<{ attempt_id: string }>(
    `SELECT s.attempt_id FROM public.agent_session s
     JOIN public.processing_lot_group g ON g.attempt_id=s.attempt_id
     JOIN public.processing_attempt a ON a.id=s.attempt_id
     JOIN public.command c ON c.id=a.command_id
     JOIN public.capture_batch b ON b.id=a.batch_id
     WHERE s.session_state IN ('waiting_input','finished','interrupted')
       AND c.actor_id=$1 AND c.target_id=$2 AND c.target_context_id=$3 AND NOT b.archived
       AND NOT EXISTS (SELECT 1 FROM public.agent_batch_pause p WHERE p.batch_id=a.batch_id)
       AND EXISTS (SELECT 1 FROM public.processing_attempt_lot m WHERE m.attempt_id=a.id AND m.state='active')
       -- Only groups with an item past a cursor, on the group's lineage or a lot it holds, so
       -- idle groups with nothing pending never crowd out one that has something.
       AND EXISTS (
         SELECT 1 FROM public.agent_session_inbox x
         LEFT JOIN public.agent_session_cursor k ON k.session_lineage_id=x.session_lineage_id
         LEFT JOIN public.processing_group_control_cursor cc ON cc.lineage_id=g.lineage_id
         WHERE x.seq > CASE WHEN x.session_lineage_id=g.lineage_id AND x.kind='revision'
           AND (x.payload->'changes' @> '[{"kind":"match_hold"}]'::jsonb
             OR x.payload->'changes' @> '[{"kind":"lot_left"}]'::jsonb)
           THEN COALESCE(cc.acked_seq,0) ELSE COALESCE(k.acked_seq,0) END
           AND NOT EXISTS (SELECT 1 FROM public.agent_session_inbox_withdrawal w WHERE w.item_id=x.id)
           AND (x.session_lineage_id=g.lineage_id OR x.session_lineage_id IN (
             SELECT m.job_id FROM public.processing_attempt_lot m
             WHERE m.attempt_id=a.id AND m.state='active')))
     ORDER BY s.queued_since`,
    [config.actorId, config.targetId, config.targetContextId],
  )
  const lineages: string[] = []
  for (const row of idle.rows) {
    const pending = await transaction(pool, async (client) => {
      const group = await lotGroupOf(client, row.attempt_id)
      // As `queueSessionResume` decides, so a group it won't queue takes no place in the page.
      const owed = group && (await resumeOwed(client, group.attemptId, group.lineageId, group))
      return owed ? group.lineageId : undefined
    })
    if (pending) {
      lineages.push(pending)
      if (lineages.length >= WAKE_PAGE) {
        break
      }
    }
  }
  return lineages
}
