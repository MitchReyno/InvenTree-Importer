import { drainFenced, notParked } from '#/agents/vm-drain.ts'
import { IntakeError } from '#/errors/intake-error.ts'
import { workerRunsColumn } from './worker-profiles.ts'
import { and, asc, eq, isNotNull, isNull, ne, notExists, notInArray, sql } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import { executeDatabaseQuery, queryDatabase, transaction } from '#/db/database.ts'
import { attemptNotHeld } from '#/processing/match/held.ts'
import { commands } from '#/db/schema.ts'
import { captureBatches } from '#/capture/schema.ts'
import type { ProcessingConfig } from '#/processing/attempts.ts'
import { processingAttempts, processingJobs, processingLanes } from '#/processing/schema.ts'
import { agentBatchPauses, agentSessions, agentSettings, agentSlots } from '#/agents/schema.ts'
import { DEFAULT_SESSION_CONCURRENCY } from '#/agents/settings.ts'
import { requireSupervisorFence, type SupervisorFence } from '#/agents/supervisor-fence.ts'
import { IntakeError } from '#/errors/intake-error.ts'

export const MAX_SESSION_SLOTS = 8

async function sessionLimit(client: PoolClient, config: ProcessingConfig) {
  const rows = await executeDatabaseQuery(
    queryDatabase(client)
      .select({ limit: agentSettings.sessionConcurrency })
      .from(agentSettings)
      .where(
        and(
          eq(agentSettings.actorId, config.actorId),
          eq(agentSettings.targetId, config.targetId),
          eq(agentSettings.targetContextId, config.targetContextId),
        ),
      ),
  )
  return rows[0]?.limit ?? DEFAULT_SESSION_CONCURRENCY
}

/**
 * Another claim holds the actor's slot lock. The claim holds its session's rows by then, so it
 * doesn't wait: it rolls back, releasing them, and the caller tries again after a pause.
 */
export class SlotLockBusy extends IntakeError {
  readonly code = 'slot_lock_busy'
  constructor() {
    super('slot_lock_busy')
  }
}

/**
 * Claims a slot for a queued session, or returns false to keep it queued. Claims for one actor
 * are serialized: the actor's slot lock is only tried, never waited for, since the caller already
 * holds its session's rows, and a claim that finds it held throws `SlotLockBusy`. The limit is
 * read on each claim, a `/1` lane holder counts as one slot, and
 * queued sessions start oldest first, Examine lead sessions before per-lot ones. No session
 * waits behind a queued Inventory, which may be held at its gate. Lowering the limit only stops
 * new claims. `vmCapacity` reads the turns the agent VM holds, which lower the limit for VM
 * sessions; it is read once the claims are serialized, so a claim never uses an older value.
 */
export async function claimSessionSlot(
  client: PoolClient,
  config: ProcessingConfig,
  attemptId: string,
  vmCapacity?: () => number,
) {
  const db = queryDatabase(client)
  const lock = await client.query<{ taken: boolean }>(
    'SELECT pg_try_advisory_xact_lock(hashtextextended($1, 7319)) AS taken',
    [`agent-slots:${config.actorId}`],
  )
  if (!lock.rows[0].taken) {
    throw new SlotLockBusy()
  }
  const held = await executeDatabaseQuery(
    db
      .select({ slot: agentSlots.slotIndex })
      .from(agentSlots)
      .where(eq(agentSlots.attemptId, attemptId)),
  )
  if (held.length) {
    return true
  }
  await executeDatabaseQuery(
    db
      .insert(agentSlots)
      .values(
        Array.from({ length: MAX_SESSION_SLOTS }, (_, slotIndex) => ({
          actorId: config.actorId,
          slotIndex,
        })),
      )
      .onConflictDoNothing(),
  )
  const occupied = await executeDatabaseQuery(
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(agentSlots)
      .where(and(eq(agentSlots.actorId, config.actorId), isNotNull(agentSlots.attemptId))),
  )
  const lane = await executeDatabaseQuery(
    db
      .select({ attemptId: processingLanes.attemptId })
      .from(processingLanes)
      .where(
        and(eq(processingLanes.actorId, config.actorId), isNotNull(processingLanes.attemptId)),
      ),
  )
  const settingLimit = await sessionLimit(client, config)
  const limit = vmCapacity === undefined ? settingLimit : Math.min(settingLimit, vmCapacity())
  const free = limit - occupied[0].count - lane.length
  if (free <= 0) {
    return false
  }
  if ((await queuedAhead(client, config, attemptId)).length >= free) {
    return false
  }
  const slots = await executeDatabaseQuery(
    db
      .select({ slotIndex: agentSlots.slotIndex })
      .from(agentSlots)
      .where(and(eq(agentSlots.actorId, config.actorId), isNull(agentSlots.attemptId)))
      .orderBy(asc(agentSlots.slotIndex))
      .limit(1)
      .for('update', { skipLocked: true }),
  )
  if (!slots.length) {
    return false
  }
  await executeDatabaseQuery(
    db
      .update(agentSlots)
      .set({ attemptId, claimedAt: new Date() })
      .where(
        and(eq(agentSlots.actorId, config.actorId), eq(agentSlots.slotIndex, slots[0].slotIndex)),
      ),
  )
  return true
}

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

/**
 * The queued sessions without a slot that a claim of `attemptId` lets go first: those before it
 * in `claimOrder` that could take a slot now.
 */
// TODO(#753): without the fence other profiles' queued work still holds a place ahead.
export async function queuedAhead(client: PoolClient, config: ProcessingConfig, attemptId: string) {
  const db = queryDatabase(client)
  const mine = await executeDatabaseQuery(
    db
      .select({
        queuedAt: agentSessions.queuedSince,
        subjectId: processingJobs.subjectId,
      })
      .from(agentSessions)
      .innerJoin(processingAttempts, eq(processingAttempts.id, agentSessions.attemptId))
      .innerJoin(processingJobs, eq(processingJobs.id, processingAttempts.jobId))
      .where(eq(agentSessions.attemptId, attemptId)),
  )
  // During the drain, work this worker can't claim holds no place ahead of work it can.
  const drainOnly = (await drainFenced(client, config.actorId, config.profileId ?? ''))
    ? workerRunsColumn(config.profileId, processingAttempts.profileId)
    : undefined
  const lot = mine[0] === undefined || mine[0].subjectId !== null
  const queuedAt = mine[0] ? sql`${mine[0].queuedAt.toISOString()}::timestamptz` : sql`now()`
  const ahead = await executeDatabaseQuery(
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
          eq(commands.actorId, config.actorId),
          eq(commands.targetId, config.targetId),
          eq(commands.targetContextId, config.targetContextId),
          eq(agentSessions.sessionState, 'queued'),
          // A cancelled attempt never runs, so it holds no place in the queue.
          notInArray(processingAttempts.state, ['cancelled', 'superseded']),
          notParked(agentSessions.attemptId),
          drainOnly,
          isNull(agentSlots.slotIndex),
          sql`(${sql.join(claimOrder(), sql`, `)}) < (${lot}::boolean, ${queuedAt}, ${attemptId}::uuid)`,
          // A queued Inventory may be waiting at its gate without a slot, so no session queues
          // behind one: Research and Images it waits for, nor another lot's ready Inventory.
          ne(processingJobs.stage, 'inventory'),
          // Nor behind a lot stage Match holds, or a lot group all of whose lots it holds: it
          // waits at its gate without a slot too.
          attemptNotHeld(db, { slotOrder: true }),
        ),
      ),
  )
  return ahead.map((row) => row.attemptId)
}

/** Only settlement or a confirmed reap frees a slot, and its turn's record goes with it. */
export async function releaseSessionSlot(client: PoolClient, attemptId: string) {
  await executeDatabaseQuery(
    queryDatabase(client)
      .update(agentSlots)
      .set({ attemptId: null, claimedAt: null, turn: null, turnChild: null, vmCommand: null })
      .where(eq(agentSlots.attemptId, attemptId)),
  )
}

/**
 * Records the turn a claim started on its slot, in the claim's transaction: nothing outside the
 * worker has started yet, so every slot this build holds says what a restart must confirm.
 */
export async function recordSlotTurn(client: PoolClient, attemptId: string, turn: bigint) {
  await executeDatabaseQuery(
    queryDatabase(client)
      .update(agentSlots)
      .set({ turn, turnChild: 'none', vmCommand: null })
      .where(eq(agentSlots.attemptId, attemptId)),
  )
}

/** What a turn is about to start outside its worker: a host process, or a command to the VM. */
export type TurnChild = { kind: 'host' } | { kind: 'vm'; command: string }

/** The turn's attempt was cancelled, superseded or replaced before it started anything. */
export class TurnAttemptNotRunning extends IntakeError {
  readonly code = 'turn_attempt_not_running'

  constructor() {
    super('turn_attempt_not_running')
  }
}

/**
 * Whether the attempt is still its job's current running one, read under share locks on the job
 * and then the attempt, the order a cancellation takes them, so a committed cancellation is seen.
 */
async function attemptStillRunning(client: PoolClient, attemptId: string) {
  const attempts = await executeDatabaseQuery(
    queryDatabase(client)
      .select({ jobId: processingAttempts.jobId })
      .from(processingAttempts)
      .where(eq(processingAttempts.id, attemptId)),
  )
  if (!attempts.length) {
    return false
  }
  const jobs = await executeDatabaseQuery(
    queryDatabase(client)
      .select({ currentAttemptId: processingJobs.currentAttemptId })
      .from(processingJobs)
      .where(eq(processingJobs.id, attempts[0].jobId))
      .for('share'),
  )
  const locked = await executeDatabaseQuery(
    queryDatabase(client)
      .select({ state: processingAttempts.state })
      .from(processingAttempts)
      .where(eq(processingAttempts.id, attemptId))
      .for('share'),
  )
  // A lot group runs while any lot still names it, whichever lot anchors it.
  const current =
    jobs[0]?.currentAttemptId === attemptId ||
    ((
      await client.query(
        `SELECT 1 FROM public.processing_attempt_lot m
         JOIN public.processing_lot_group g ON g.attempt_id=m.attempt_id
         JOIN public.processing_job j ON j.id=m.job_id AND j.current_attempt_id=m.attempt_id
         WHERE m.attempt_id=$1 AND m.state='active' LIMIT 1`,
        [attemptId],
      )
    ).rowCount ?? 0) > 0
  return locked[0]?.state === 'running' && current
}

/**
 * Commits what a turn is about to start, before it starts it. A turn whose slot no longer holds
 * it refuses, and so does a worker that lost its supervisor lock, so nothing is started that a
 * restart could not find. So does a turn whose attempt has stopped running, so a cancellation
 * committed while the turn waited for its runner sends nothing.
 */
/**
 * Whether the turn may still act: the supervisor's fence holds, its attempt runs and it holds its
 * slot. Locks the job and attempt rows for share, in the order cancellation takes them, and the
 * slot row without waiting (`55P03` when another change holds it), so all stay so until the
 * caller's transaction ends.
 */
export async function requireTurnOwned(
  client: PoolClient,
  attemptId: string,
  turn: bigint,
  fence: SupervisorFence | undefined,
) {
  await requireSupervisorFence(client, fence, 'ownership')
  if (!(await attemptStillRunning(client, attemptId))) {
    throw new TurnAttemptNotRunning()
  }
  const slot = await client.query(
    'SELECT 1 FROM public.agent_slot WHERE attempt_id=$1 AND turn=$2 FOR SHARE NOWAIT',
    [attemptId, turn.toString()],
  )
  if (!slot.rowCount) {
    throw new TurnAttemptNotRunning()
  }
}

export async function recordTurnChild(
  pool: Pool,
  attemptId: string,
  turn: bigint,
  child: TurnChild,
  fence: SupervisorFence | undefined,
) {
  await transaction(pool, async (client) => {
    await requireSupervisorFence(client, fence, 'ownership')
    if (!(await attemptStillRunning(client, attemptId))) {
      throw new TurnAttemptNotRunning()
    }
    const recorded = await executeDatabaseQuery(
      queryDatabase(client)
        .update(agentSlots)
        .set({ turnChild: child.kind, vmCommand: child.kind === 'vm' ? child.command : null })
        .where(and(eq(agentSlots.attemptId, attemptId), eq(agentSlots.turn, turn)))
        .returning({ slot: agentSlots.slotIndex }),
    )
    if (!recorded.length) {
      throw new Error('turn_child_unrecorded')
    }
  })
}
