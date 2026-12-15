import type { ProcessingStateDto, SessionStateDto } from '@invimport/contracts'
import { and, asc, eq, gt, inArray, notExists, notInArray, or, sql, type SQL } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import {
  agentBatchPauses,
  agentSessionCursors,
  agentSessionInbox,
  agentSessions,
  agentSlots,
} from '#/agents/schema.ts'
import { deliverableInboxItem } from '#/agents/tools/inbox.repository.ts'
import { captureBatches } from '#/capture/schema.ts'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { commands } from '#/db/schema.ts'
import { attemptNotHeld, matchHolds } from '#/processing/match/held.repository.ts'
import {
  processingAttemptLots,
  processingAttempts,
  processingInputs,
  processingJobs,
  processingProfileRecords,
} from '#/processing/schema.ts'
import type { Scope } from '#/agents/model.ts'
import { notParked } from '#/agents/vm-drain.repository.ts'
import { claimOrder } from './slots.repository.ts'

export function selectRunningSessions(
  pool: Pool,
  actorId: string,
  targetId: string,
  targetContextId: string,
) {
  return executeDatabaseQuery(
    queryDatabase(pool)
      .select({
        attemptId: agentSessions.attemptId,
        turnCount: agentSessions.turnCount,
        jobId: processingAttempts.jobId,
        batchId: processingAttempts.batchId,
      })
      .from(agentSessions)
      .innerJoin(processingAttempts, eq(processingAttempts.id, agentSessions.attemptId))
      .innerJoin(commands, eq(commands.id, processingAttempts.commandId))
      .where(
        and(
          eq(commands.actorId, actorId),
          eq(commands.targetId, targetId),
          eq(commands.targetContextId, targetContextId),
          inArray(agentSessions.sessionState, ['running', 'cancelling']),
          // A session still holding a slot is not this sweep's: its turn may still be running.
          notExists(
            queryDatabase(pool)
              .select({ slot: agentSlots.slotIndex })
              .from(agentSlots)
              .where(eq(agentSlots.attemptId, agentSessions.attemptId)),
          ),
        ),
      ),
  )
}

export function selectCancelledIdleSessions(
  pool: Pool,
  actorId: string,
  targetId: string,
  targetContextId: string,
  sessionStates: SessionStateDto[],
) {
  return executeDatabaseQuery(
    queryDatabase(pool)
      .select({
        attemptId: agentSessions.attemptId,
        jobId: processingAttempts.jobId,
        batchId: processingAttempts.batchId,
      })
      .from(agentSessions)
      .innerJoin(processingAttempts, eq(processingAttempts.id, agentSessions.attemptId))
      .innerJoin(commands, eq(commands.id, processingAttempts.commandId))
      .where(
        and(
          eq(commands.actorId, actorId),
          eq(commands.targetId, targetId),
          eq(commands.targetContextId, targetContextId),
          or(
            and(
              inArray(agentSessions.sessionState, sessionStates),
              eq(processingAttempts.state, 'cancelled'),
            ),
            and(
              eq(agentSessions.sessionState, 'queued'),
              eq(processingAttempts.state, 'superseded'),
            ),
            // A lot group whose last lot left it is over, whatever its idle state.
            and(
              inArray(agentSessions.sessionState, sessionStates),
              eq(processingAttempts.state, 'superseded'),
              sql`EXISTS (SELECT 1 FROM public.processing_lot_group g WHERE g.attempt_id = ${processingAttempts.id})`,
            ),
          ),
        ),
      ),
  )
}

export function selectResumeCandidate(client: PoolClient, sessionLineageId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        attemptId: agentSessions.attemptId,
        state: agentSessions.sessionState,
        batchId: processingAttempts.batchId,
        profileId: processingAttempts.profileId,
        actorId: commands.actorId,
      })
      .from(agentSessions)
      .innerJoin(processingAttempts, eq(processingAttempts.id, agentSessions.attemptId))
      .innerJoin(commands, eq(commands.id, processingAttempts.commandId))
      .where(eq(agentSessions.sessionLineageId, sessionLineageId))
      .orderBy(sql`${processingAttempts.number} DESC`)
      .limit(1),
  )
}

export function selectTurnSession(client: PoolClient, attemptId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        state: agentSessions.sessionState,
        attemptState: processingAttempts.state,
        turnCount: agentSessions.turnCount,
        startupTimeouts: agentSessions.startupTimeouts,
        lineageId: agentSessions.sessionLineageId,
        providerSessionId: agentSessions.nativeSessionId,
        jobId: processingAttempts.jobId,
        batchId: processingAttempts.batchId,
        inputBytes: processingInputs.manifestBytes,
        inputDigest: processingInputs.manifestDigest,
        instructions: processingProfileRecords.instructionBytes,
        instructionDigest: processingProfileRecords.instructionDigest,
        actorId: commands.actorId,
        targetId: commands.targetId,
        targetContextId: commands.targetContextId,
        archived: captureBatches.archived,
        profileId: processingAttempts.profileId,
      })
      .from(agentSessions)
      .innerJoin(processingAttempts, eq(processingAttempts.id, agentSessions.attemptId))
      .innerJoin(commands, eq(commands.id, processingAttempts.commandId))
      .innerJoin(captureBatches, eq(captureBatches.id, processingAttempts.batchId))
      .innerJoin(processingInputs, eq(processingInputs.id, processingAttempts.inputId))
      .innerJoin(
        processingProfileRecords,
        eq(processingProfileRecords.id, processingAttempts.profileId),
      )
      .where(eq(agentSessions.attemptId, attemptId)),
  )
}

export function selectAttemptBatchStream(
  client: PoolClient,
  id: string,
  actorId: string,
  targetId: string,
  targetContextId: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ batchId: processingAttempts.batchId, streamId: captureBatches.streamId })
      .from(processingAttempts)
      .innerJoin(commands, eq(commands.id, processingAttempts.commandId))
      .innerJoin(captureBatches, eq(captureBatches.id, processingAttempts.batchId))
      .where(
        and(
          eq(processingAttempts.id, id),
          eq(commands.actorId, actorId),
          eq(commands.targetId, targetId),
          eq(commands.targetContextId, targetContextId),
          // The batch is held to the same scope, as a Capture read would hold it.
          eq(captureBatches.actorId, actorId),
          eq(captureBatches.targetId, targetId),
          eq(captureBatches.targetContextId, targetContextId),
        ),
      ),
  )
}

export function selectScopedAttemptBatch(
  client: PoolClient,
  id: string,
  actorId: string,
  targetId: string,
  targetContextId: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ batchId: processingAttempts.batchId })
      .from(processingAttempts)
      .innerJoin(commands, eq(commands.id, processingAttempts.commandId))
      .where(
        and(
          eq(processingAttempts.id, id),
          eq(commands.actorId, actorId),
          eq(commands.targetId, targetId),
          eq(commands.targetContextId, targetContextId),
        ),
      ),
  )
}

export function selectCapabilitySession(
  client: PoolClient | Pool,
  capabilitySha256: NonSharedBuffer,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        attemptId: agentSessions.attemptId,
        lineageId: agentSessions.sessionLineageId,
        jobId: processingJobs.id,
        batchId: processingJobs.batchId,
        subjectId: processingJobs.subjectId,
        stage: processingJobs.stage,
        profileId: processingAttempts.profileId,
        commandId: processingAttempts.commandId,
        inputId: processingAttempts.inputId,
        inputBytes: processingInputs.manifestBytes,
        inputDigest: processingInputs.manifestDigest,
      })
      .from(agentSessions)
      .innerJoin(processingAttempts, eq(processingAttempts.id, agentSessions.attemptId))
      .innerJoin(processingJobs, eq(processingJobs.id, processingAttempts.jobId))
      .innerJoin(processingInputs, eq(processingInputs.id, processingAttempts.inputId))
      .where(
        and(
          eq(agentSessions.capabilitySha256, capabilitySha256),
          eq(agentSessions.sessionState, 'running'),
        ),
      ),
  )
}

export function selectAttemptStream(client: PoolClient, id: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ batchId: captureBatches.id, streamId: captureBatches.streamId })
      .from(processingAttempts)
      .innerJoin(captureBatches, eq(captureBatches.id, processingAttempts.batchId))
      .where(eq(processingAttempts.id, id)),
  )
}

export function selectHeldSession(client: PoolClient, attemptId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        attemptId: agentSessions.attemptId,
        jobId: processingAttempts.jobId,
        batchId: processingAttempts.batchId,
        turnCount: agentSessions.turnCount,
      })
      .from(agentSessions)
      .innerJoin(processingAttempts, eq(processingAttempts.id, agentSessions.attemptId))
      .where(eq(agentSessions.attemptId, attemptId)),
  )
}

export function selectScopedTurnCount(
  client: PoolClient,
  attemptId: string,
  actorId: string,
  targetId: string,
  targetContextId: string,
) {
  return client.query<{ turn_count: string }>(
    `
    SELECT session.turn_count
    FROM agent_session session
    JOIN processing_attempt attempt ON attempt.id = session.attempt_id
    JOIN command command ON command.id = attempt.command_id
    WHERE session.attempt_id = $1
      AND command.actor_id = $2 AND command.target_id = $3 AND command.target_context_id = $4`,
    [attemptId, actorId, targetId, targetContextId],
  )
}

export function selectResumeFacts(client: PoolClient, attemptId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        startupTimeouts: agentSessions.startupTimeouts,
        providerSessionId: agentSessions.nativeSessionId,
        jobId: processingAttempts.jobId,
      })
      .from(agentSessions)
      .innerJoin(processingAttempts, eq(processingAttempts.id, agentSessions.attemptId))
      .where(eq(agentSessions.attemptId, attemptId)),
  )
}

export function selectQueuedScanTakes(client: PoolClient, attemptId: string) {
  const db = queryDatabase(client)
  return executeDatabaseQuery(
    db
      .select({ takes: sql<boolean>`${attemptNotHeld(db)}` })
      .from(agentSessions)
      .innerJoin(processingAttempts, eq(processingAttempts.id, agentSessions.attemptId))
      .innerJoin(processingJobs, eq(processingJobs.id, processingAttempts.jobId))
      .where(and(eq(agentSessions.attemptId, attemptId))),
  )
}

export function selectContinuationFacts(
  client: PoolClient,
  attemptIds: string[],
  jobIds: string[],
) {
  return client.query<{
    attempt_id: string
    job_id: string
    batch_id: string
    session_state: SessionStateDto | null
    turn_count: string | null
    attempt_state: ProcessingStateDto
    current_attempt_id: string | null
    paused: boolean
    archived: boolean
  }>(
    `SELECT v.attempt_id, v.job_id, a.batch_id, s.session_state, s.turn_count::text, a.state AS attempt_state,
            j.current_attempt_id, b.archived,
            EXISTS (SELECT 1 FROM public.agent_batch_pause p WHERE p.batch_id = a.batch_id) AS paused
       FROM unnest($1::uuid[], $2::uuid[]) AS v(attempt_id, job_id)
       JOIN public.processing_attempt a ON a.id = v.attempt_id
       JOIN public.processing_job j ON j.id = v.job_id
       JOIN public.capture_batch b ON b.id = a.batch_id
       LEFT JOIN public.agent_session s ON s.attempt_id = a.id`,
    [attemptIds, jobIds],
  )
}

export function selectSessionCommand(pool: Pool, id: string) {
  return executeDatabaseQuery(
    queryDatabase(pool)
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
      .where(eq(commands.id, id)),
  )
}

export function selectPendingLineages(pool: Pool, config: Scope, limit: number) {
  const db = queryDatabase(pool)
  // A paused batch's sessions are not resumed until Resume.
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
  return executeDatabaseQuery(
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
          gt(
            agentSessionInbox.seq,
            sql`COALESCE((SELECT ${agentSessionCursors.ackedSeq} FROM ${agentSessionCursors} WHERE ${agentSessionCursors.sessionLineageId} = ${agentSessions.sessionLineageId}), 0)`,
          ),
          // A withdrawn item wakes nothing.
          deliverableInboxItem(),
        ),
      )
      .orderBy(asc(agentSessions.sessionLineageId))
      .limit(limit),
  )
}

export function selectWakeCandidates(
  pool: Pool,
  actorId: string,
  targetId: string,
  targetContextId: string,
  drainOnly: SQL | undefined,
  inClaimOrder: boolean,
  limit: number,
) {
  const db = queryDatabase(pool)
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
          eq(commands.actorId, actorId),
          eq(commands.targetId, targetId),
          eq(commands.targetContextId, targetContextId),
          eq(agentSessions.sessionState, 'queued'),
          notInArray(processingAttempts.state, ['cancelled', 'superseded']),
          // A parked attempt never runs again.
          notParked(agentSessions.attemptId),
          drainOnly,
          // A lot stage Match holds would only wait at its claim; it takes no place in this scan.
          // A lot group takes one while any of its lots is not held.
          attemptNotHeld(db),
        ),
      )
      .orderBy(
        ...(inClaimOrder
          ? claimOrder()
          : [asc(agentSessions.queuedSince), asc(agentSessions.attemptId)]),
      )
      .limit(limit),
  )
}

export function selectModeOwedLineages(
  pool: Pool,
  actorId: string,
  targetId: string,
  targetContextId: string,
) {
  return pool.query<{ lineage_id: string }>(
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
    [actorId, targetId, targetContextId],
  )
}

export function selectPendingGroups(
  pool: Pool,
  actorId: string,
  targetId: string,
  targetContextId: string,
) {
  return pool.query<{ attempt_id: string }>(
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
    [actorId, targetId, targetContextId],
  )
}

export function selectHeldGroupLots(
  client: PoolClient,
  actorId: string,
  targetId: string,
  targetContextId: string,
  batchId: string | null,
) {
  const db = queryDatabase(client)
  return executeDatabaseQuery(
    db
      .select({ jobId: processingAttemptLots.jobId })
      .from(processingAttemptLots)
      .innerJoin(processingJobs, eq(processingJobs.id, processingAttemptLots.jobId))
      .where(
        and(
          eq(processingAttemptLots.state, 'active'),
          sql`EXISTS (SELECT 1 FROM public.processing_lot_group g
                       WHERE g.attempt_id = ${processingAttemptLots.attemptId})`,
          sql`EXISTS (SELECT 1 FROM public.capture_batch b
                       WHERE b.id = ${processingJobs.batchId} AND b.actor_id = ${actorId}
                         AND b.target_id = ${targetId}
                         AND b.target_context_id = ${targetContextId}
                         AND (${batchId}::uuid IS NULL OR b.id = ${batchId}::uuid))`,
          matchHolds(db),
        ),
      ),
  )
}
