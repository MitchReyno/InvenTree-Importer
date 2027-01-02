import { and, count, eq, exists, isNull, ne, notExists, notInArray, or, sql } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import type { Scope } from '#/agents/model.ts'
import { agentBatchPauses, agentSessions, agentSlots } from '#/agents/schema.ts'
import { captureBatches } from '#/capture/schema.ts'
import { commandInScope } from '#/db/command.repository.ts'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { commands } from '#/db/schema.ts'
import { attemptNotHeld } from '#/processing/match/held.repository.ts'
import { processingAttempts, processingJobs } from '#/processing/schema.ts'
import { claimOrder } from './slots.repository.ts'

/** A queued session as it was queued: queued again, it is another entry. */
export interface QueuedEntry {
  attemptId: string
  queuedSince: Date
}

/** Which queued sessions a worker may start. */
export interface StartRules {
  scope: Scope
  /** The handler version this worker runs first turns of. */
  handlerVersion: string
  /** The VM's profile: the only one a VM worker runs, and the one a host worker never does. */
  vmProfileId: string
  servesVm: boolean
  /** Sessions that couldn't start a moment ago. */
  aside: readonly QueuedEntry[]
}

/** The queued sessions the rules let start, apart from what Match holds. */
function startable(db: ReturnType<typeof queryDatabase>, rules: StartRules) {
  const { aside, handlerVersion, scope, servesVm, vmProfileId } = rules
  return [
    commandInScope(scope),
    eq(agentSessions.sessionState, 'queued'),
    // Archived or paused work does not run until it is put back.
    eq(captureBatches.archived, false),
    notExists(
      db
        .select({ batchId: agentBatchPauses.batchId })
        .from(agentBatchPauses)
        .where(eq(agentBatchPauses.batchId, processingAttempts.batchId)),
    ),
    // A replaced attempt never runs. Every lot of a group names its one attempt.
    notInArray(processingAttempts.state, ['cancelled', 'superseded']),
    exists(
      db
        .select({ one: sql`1` })
        .from(sql`public.processing_job named`)
        .where(sql`named.current_attempt_id = ${processingAttempts.id}`),
    ),
    (servesVm ? eq : ne)(processingAttempts.profileId, vmProfileId),
    // Only a first turn is bound to the version that queued it.
    or(ne(agentSessions.turnCount, 0n), eq(commands.handlerVersion, handlerVersion)),
    sql`NOT EXISTS (
      SELECT 1 FROM unnest(
        ${sql.param(aside.map((entry) => entry.attemptId))}::uuid[],
        ${sql.param(aside.map((entry) => entry.queuedSince.toISOString()))}::timestamptz[]
      ) AS entry(attempt_id, queued_since)
      WHERE entry.attempt_id = ${agentSessions.attemptId}
        AND entry.queued_since = ${agentSessions.queuedSince})`,
  ]
}

/** The sessions to start next, in the order they take slots. */
export function selectStartableSessions(pool: Pool, rules: StartRules, limit: number) {
  const db = queryDatabase(pool)
  return executeDatabaseQuery(
    db
      .select({
        attemptId: agentSessions.attemptId,
        turnCount: agentSessions.turnCount,
        queuedSince: agentSessions.queuedSince,
      })
      .from(agentSessions)
      .innerJoin(processingAttempts, eq(processingAttempts.id, agentSessions.attemptId))
      .innerJoin(commands, eq(commands.id, processingAttempts.commandId))
      .innerJoin(captureBatches, eq(captureBatches.id, processingAttempts.batchId))
      .innerJoin(processingJobs, eq(processingJobs.id, processingAttempts.jobId))
      // A lot Match holds would only wait at its claim. One whose identity needs its repair is
      // read, because its claim makes the repair.
      .where(and(...startable(db, rules), attemptNotHeld(db)))
      .orderBy(...claimOrder())
      .limit(limit),
  )
}

/** How many queued sessions could take a slot now and hold none. */
export function selectSessionsAwaitingSlot(client: PoolClient, rules: StartRules) {
  const db = queryDatabase(client)
  return executeDatabaseQuery(
    db
      .select({ waiting: count() })
      .from(agentSessions)
      .innerJoin(processingAttempts, eq(processingAttempts.id, agentSessions.attemptId))
      .innerJoin(commands, eq(commands.id, processingAttempts.commandId))
      .innerJoin(captureBatches, eq(captureBatches.id, processingAttempts.batchId))
      .innerJoin(processingJobs, eq(processingJobs.id, processingAttempts.jobId))
      .leftJoin(agentSlots, eq(agentSlots.attemptId, agentSessions.attemptId))
      .where(
        and(
          ...startable(db, rules),
          isNull(agentSlots.slotIndex),
          attemptNotHeld(db, { slotOrder: true }),
        ),
      ),
  )
}
