import {
  and,
  asc,
  eq,
  isNotNull,
  isNull,
  ne,
  notExists,
  notInArray,
  sql,
  type SQL,
} from 'drizzle-orm'
import type { PoolClient } from 'pg'
import { agentBatchPauses, agentSessions, agentSlots } from '#/agents/schema.ts'
import { captureBatches } from '#/capture/schema.ts'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { commands } from '#/db/schema.ts'
import { notParked } from '#/agents/vm-drain.repository.ts'
import { attemptNotHeld } from '#/processing/match/held.repository.ts'
import { processingAttempts, processingJobs } from '#/processing/schema.ts'

type SlotRow = typeof agentSlots.$inferSelect

/**
 * The order queued sessions take slots in: Examine leads (no subject) first, as they form the lots
 * the rest work on, then oldest first. The query joins `processing_job` for the session's job.
 */
export function claimOrder() {
  return [
    sql`${processingJobs.subjectId} IS NOT NULL`,
    sql`${agentSessions.queuedSince}`,
    sql`${agentSessions.attemptId}`,
  ]
}

export function selectAttemptSlot(client: PoolClient, attemptId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ slot: agentSlots.slotIndex })
      .from(agentSlots)
      .where(eq(agentSlots.attemptId, attemptId)),
  )
}

export function selectTurnSlot(client: PoolClient, attemptId: string, turn: bigint) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ slot: agentSlots.slotIndex })
      .from(agentSlots)
      .where(and(eq(agentSlots.attemptId, attemptId), eq(agentSlots.turn, turn))),
  )
}

export function insertSlots(client: PoolClient, from: { actorId: string; slotIndex: number }[]) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(agentSlots).values(from).onConflictDoNothing(),
  )
}

export function selectClaimedSlotCount(client: PoolClient, actorId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ count: sql<number>`count(*)::int` })
      .from(agentSlots)
      .where(and(eq(agentSlots.actorId, actorId), isNotNull(agentSlots.attemptId))),
  )
}

export function lockFreeSlot(client: PoolClient, actorId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ slotIndex: agentSlots.slotIndex })
      .from(agentSlots)
      .where(and(eq(agentSlots.actorId, actorId), isNull(agentSlots.attemptId)))
      .orderBy(asc(agentSlots.slotIndex))
      .limit(1)
      .for('update', { skipLocked: true }),
  )
}

export function updateSlotClaimed(
  client: PoolClient,
  attemptId: string,
  claimedAt: Date,
  actorId: string,
  slotIndex: number,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(agentSlots)
      .set({ attemptId, claimedAt })
      .where(and(eq(agentSlots.actorId, actorId), eq(agentSlots.slotIndex, slotIndex))),
  )
}

export function selectQueuedSession(client: PoolClient, attemptId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        queuedAt: agentSessions.queuedSince,
        subjectId: processingJobs.subjectId,
      })
      .from(agentSessions)
      .innerJoin(processingAttempts, eq(processingAttempts.id, agentSessions.attemptId))
      .innerJoin(processingJobs, eq(processingJobs.id, processingAttempts.jobId))
      .where(eq(agentSessions.attemptId, attemptId)),
  )
}

export function selectQueuedAhead(
  client: PoolClient,
  actorId: string,
  targetId: string,
  targetContextId: string,
  drainOnly: SQL | undefined,
  lot: boolean,
  queuedAt: Date | null,
  attemptId: string,
) {
  const db = queryDatabase(client)
  return executeDatabaseQuery(
    db
      .select({ attemptId: agentSessions.attemptId })
      .from(agentSessions)
      .innerJoin(processingAttempts, eq(processingAttempts.id, agentSessions.attemptId))
      .innerJoin(commands, eq(commands.id, processingAttempts.commandId))
      .leftJoin(agentSlots, eq(agentSlots.attemptId, agentSessions.attemptId))
      .innerJoin(captureBatches, eq(captureBatches.id, processingAttempts.batchId))
      .innerJoin(processingJobs, eq(processingJobs.id, processingAttempts.jobId))
      .where(
        and(
          // Archived or paused work does not run, so it holds no place in the queue.
          eq(captureBatches.archived, false),
          notExists(
            db
              .select({ batchId: agentBatchPauses.batchId })
              .from(agentBatchPauses)
              .where(eq(agentBatchPauses.batchId, processingAttempts.batchId)),
          ),
          // The same queue this worker schedules; occupancy above still counts every slot.
          eq(commands.actorId, actorId),
          eq(commands.targetId, targetId),
          eq(commands.targetContextId, targetContextId),
          eq(agentSessions.sessionState, 'queued'),
          // A cancelled attempt never runs, so it holds no place in the queue.
          notInArray(processingAttempts.state, ['cancelled', 'superseded']),
          notParked(agentSessions.attemptId),
          drainOnly,
          isNull(agentSlots.slotIndex),
          sql`(${sql.join(claimOrder(), sql`, `)}) < (${lot}::boolean, ${queuedAt ? sql`${queuedAt.toISOString()}::timestamptz` : sql`now()`}, ${attemptId}::uuid)`,
          // A queued Inventory may be waiting at its gate without a slot, so no session queues
          // behind one: Research and Images it waits for, nor another lot's ready Inventory.
          ne(processingJobs.stage, 'inventory'),
          // Nor behind a lot stage Match holds, or a lot group all of whose lots it holds: it
          // waits at its gate without a slot too.
          attemptNotHeld(db, { slotOrder: true }),
        ),
      ),
  )
}

export function updateSlotReleased(client: PoolClient, attemptId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(agentSlots)
      .set({ attemptId: null, claimedAt: null, turn: null, turnChild: null, vmCommand: null })
      .where(eq(agentSlots.attemptId, attemptId)),
  )
}

export function updateSlotTurn(
  client: PoolClient,
  turn: bigint,
  turnChild: SlotRow['turnChild'],
  attemptId: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(agentSlots)
      .set({ turn, turnChild: turnChild, vmCommand: null })
      .where(eq(agentSlots.attemptId, attemptId)),
  )
}

export function updateTurnChild(
  client: PoolClient,
  turnChild: 'host' | 'vm',
  vmCommand: string | null,
  attemptId: string,
  turn: bigint,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(agentSlots)
      .set({ turnChild: turnChild, vmCommand: vmCommand })
      .where(and(eq(agentSlots.attemptId, attemptId), eq(agentSlots.turn, turn)))
      .returning({ slot: agentSlots.slotIndex }),
  )
}

export function lockTurnSlot(client: PoolClient, attemptId: string, turn: string) {
  return client.query(
    'SELECT 1 FROM public.agent_slot WHERE attempt_id=$1 AND turn=$2 FOR SHARE NOWAIT',
    [attemptId, turn],
  )
}

export function selectHeldSlots(client: PoolClient, actorId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        attemptId: agentSlots.attemptId,
        turn: agentSlots.turn,
        child: agentSlots.turnChild,
        vmCommand: agentSlots.vmCommand,
        targetId: commands.targetId,
        targetContextId: commands.targetContextId,
      })
      .from(agentSlots)
      .leftJoin(processingAttempts, eq(processingAttempts.id, agentSlots.attemptId))
      .leftJoin(commands, eq(commands.id, processingAttempts.commandId))
      .where(and(eq(agentSlots.actorId, actorId), isNotNull(agentSlots.attemptId)))
      .orderBy(agentSlots.slotIndex),
  )
}

export function updateConfirmedSlotReleased(
  client: PoolClient,
  actorId: string,
  attemptId: string,
  turn: bigint | null,
  turnChild: SlotRow['turnChild'],
  vmCommand: string | null,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(agentSlots)
      .set({ attemptId: null, claimedAt: null, turn: null, turnChild: null, vmCommand: null })
      .where(
        and(
          eq(agentSlots.actorId, actorId),
          eq(agentSlots.attemptId, attemptId),
          sql`${agentSlots.turn} IS NOT DISTINCT FROM ${turn}::bigint`,
          sql`${agentSlots.turnChild} IS NOT DISTINCT FROM ${turnChild}::text`,
          sql`${agentSlots.vmCommand} IS NOT DISTINCT FROM ${vmCommand}::text`,
        ),
      )
      .returning({ slot: agentSlots.slotIndex }),
  )
}

export function selectSlotTurnChild(client: PoolClient, attemptId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ turnChild: agentSlots.turnChild })
      .from(agentSlots)
      .where(eq(agentSlots.attemptId, attemptId)),
  )
}

/** Serialises slot claims of one actor. */
export function lockActorSlots(client: PoolClient, key: string) {
  return client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 7319))', [key])
}
