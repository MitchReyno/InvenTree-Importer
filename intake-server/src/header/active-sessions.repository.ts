import { and, desc, eq, inArray, isNotNull, or, sql } from 'drizzle-orm'
import type { PoolClient } from 'pg'
import { agentSessions, agentSlots } from '#/agents/schema.ts'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { commands } from '#/db/schema.ts'
import {
  processingAttempts,
  processingInputs,
  processingJobs,
  processingLanes,
} from '#/processing/schema.ts'

export function selectActiveSessions(
  client: PoolClient,
  actorId: string,
  targetId: string,
  targetContextId: string,
  batchId: string | null,
  limit: number,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        session: agentSessions,
        attempt: processingAttempts,
        stage: processingJobs.stage,
        currentAttempt: processingJobs.currentAttemptId,
        bytes: processingInputs.manifestBytes,
        digest: processingInputs.manifestDigest,
        laneAttempt: processingLanes.attemptId,
        slotAttempt: agentSlots.attemptId,
      })
      .from(agentSessions)
      .innerJoin(processingAttempts, eq(processingAttempts.id, agentSessions.attemptId))
      .innerJoin(processingInputs, eq(processingInputs.id, processingAttempts.inputId))
      .innerJoin(processingJobs, eq(processingJobs.id, processingAttempts.jobId))
      .innerJoin(commands, eq(commands.id, processingAttempts.commandId))
      .leftJoin(processingLanes, eq(processingLanes.actorId, commands.actorId))
      .leftJoin(agentSlots, eq(agentSlots.attemptId, agentSessions.attemptId))
      .where(
        and(
          eq(commands.actorId, actorId),
          eq(commands.targetId, targetId),
          eq(commands.targetContextId, targetContextId),
          or(
            eq(processingLanes.attemptId, processingAttempts.id),
            // A slot holder stays visible even after a cancel, until its child is reaped.
            isNotNull(agentSlots.attemptId),
            inArray(processingAttempts.state, ['queued', 'running']),
            // A session waiting for an answer is listed, labelled as holding no slot.
            eq(agentSessions.sessionState, 'waiting_input'),
          ),
        ),
      )
      .orderBy(
        desc(
          sql`CASE WHEN ${processingLanes.attemptId} = ${processingAttempts.id} OR ${agentSlots.attemptId} IS NOT NULL THEN 1 ELSE 0 END`,
        ),
        desc(sql`CASE WHEN ${processingAttempts.batchId} = ${batchId} THEN 1 ELSE 0 END`),
        desc(agentSessions.queuedAt),
        desc(agentSessions.attemptId),
      )
      .limit(limit),
  )
}
