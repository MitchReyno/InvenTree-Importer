import { sql, type AnyColumn, type SQL } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'

import { lockBatchNoKey } from '#/capture/reads.service.ts'
import { transaction } from '#/db/database.ts'
import { IntakeError } from '#/errors/intake-error.ts'
import type { EventLog } from '#/events/log.ts'
import type { ProcessingConfig } from '#/processing/attempts.service.ts'
import { successorsCurrent } from '#/processing/stable-identity.service.ts'

/**
 * The `shared-vm-agent/3` cutover's drain (design, "State for the cutover"): a persisted fence per
 * actor that every boundary creating or requeueing a `/3` attempt reads, the parked mark on queued
 * `/3` attempts that can't run under it, and the completion check derived from retained work.
 */

/** The profile the cutover drains. */
export const DRAINED_PROFILE = 'shared-vm-agent/3'

/** Why a queued `/3` attempt was parked (`agent_session_parked.reason`). */
export type ParkReason = 'paused' | 'archived' | 'inventory_gate' | 'unstarted' | 'startup_timeout'

/** Which child set the fence. */
export type FenceSetter = 'api' | 'worker'

/** The actor's retained `/3` work, as the completion check counts it. */
export interface RetainedVmWork {
  running: number
  queued: number
  heldSlots: number
  heldLanes: number
}

/** `hashtextextended` seed of the drain key, apart from the supervisor's lock and fence seeds. */
const DRAIN_FENCE_SEED = 7322

function drainKey(actorId: string) {
  return `agent-vm-drain:${actorId}`
}

/**
 * Whether a boundary about to create, requeue or resume an attempt of `profileId` is fenced. It
 * holds the actor's drain key shared to the end of the caller's transaction, so a fence being set
 * waits for it: a boundary that reads no fence commits before the fence does.
 */
export async function drainFenced(client: PoolClient, actorId: string, profileId: string) {
  if (profileId !== DRAINED_PROFILE) {
    return false
  }
  await client.query('SELECT pg_advisory_xact_lock_shared(hashtextextended($1, $2))', [
    drainKey(actorId),
    DRAIN_FENCE_SEED,
  ])
  const rows = await client.query('SELECT 1 FROM public.agent_vm_drain_fence WHERE actor_id=$1', [
    actorId,
  ])
  return rows.rowCount === 1
}

/**
 * Sets the actor's fence at a drain start. Setting it again changes nothing, and nothing clears
 * it: a later start with the setting off leaves it as it is.
 */
export async function setDrainFence(client: PoolClient, actorId: string, setBy: FenceSetter) {
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, $2))', [
    drainKey(actorId),
    DRAIN_FENCE_SEED,
  ])
  await client.query(
    `INSERT INTO public.agent_vm_drain_fence(actor_id,set_by) VALUES($1,$2)
     ON CONFLICT (actor_id) DO NOTHING`,
    [actorId, setBy],
  )
}

/** Sets a drain start's fence in its own transaction, before the child admits any work. */
export function enterDrain(pool: Pool, actorId: string, setBy: FenceSetter) {
  return transaction(pool, (client) => setDrainFence(client, actorId, setBy))
}

/** Parks a queued `/3` attempt for the upgrade; its input, inbox and turn count are kept. */
export async function parkSession(client: PoolClient, attemptId: string, reason: ParkReason) {
  await client.query(
    `INSERT INTO public.agent_session_parked(attempt_id,reason) VALUES($1,$2)
     ON CONFLICT (attempt_id) DO NOTHING`,
    [attemptId, reason],
  )
}

/**
 * Records that a `/3` turn was claimed under the fence, in the claim's transaction: it and every
 * later turn of the attempt are given no inbox item. The first such turn is kept.
 */
export async function withholdTurnInbox(client: PoolClient, attemptId: string, turn: bigint) {
  await client.query(
    `INSERT INTO public.agent_session_drain_turn(attempt_id,turn) VALUES($1,$2)
     ON CONFLICT (attempt_id) DO NOTHING`,
    [attemptId, turn.toString()],
  )
}

/**
 * Whether the attempt's running turn was claimed under the fence, so its inbox is withheld: the
 * session tool server asks this for every read, acknowledgement and pending count.
 */
export async function turnInboxWithheld(client: PoolClient, attemptId: string) {
  const rows = await client.query(
    `SELECT 1 FROM public.agent_session_drain_turn d
     JOIN public.agent_session s ON s.attempt_id=d.attempt_id
     WHERE d.attempt_id=$1 AND d.turn <= s.turn_count`,
    [attemptId],
  )
  return rows.rowCount === 1
}

/** A query condition: the attempt in `attemptId` is not parked. */
export function notParked(attemptId: AnyColumn): SQL {
  return sql`NOT EXISTS (SELECT 1 FROM public.agent_session_parked p WHERE p.attempt_id=${attemptId})`
}

export async function sessionParked(client: PoolClient, attemptId: string) {
  const rows = await client.query('SELECT 1 FROM public.agent_session_parked WHERE attempt_id=$1', [
    attemptId,
  ])
  return rows.rowCount === 1
}

/**
 * The actor's retained `/3` work, read now: sessions running (or cancelling), sessions queued and
 * not parked whose attempt can still run, and every held slot and lane of the actor, whatever its
 * profile (`agents/held-capacity.ts` decides when those are released).
 */
export async function retainedVmWork(
  client: Pool | PoolClient,
  actorId: string,
  targetId?: string,
): Promise<RetainedVmWork> {
  // A target-wide effects switch also covers other operators' attempts for that target.
  // Actor-only admission runs on the worker's grants and needs no Capture read.
  const targetAttempts = targetId
    ? `target_attempts AS (
         SELECT a.id FROM public.processing_attempt a
         JOIN public.capture_batch b ON b.id=a.batch_id WHERE b.target_id=$3
       ),`
    : ''
  const heldScope = targetId
    ? '(actor_id=$1 OR attempt_id IN (SELECT id FROM target_attempts))'
    : 'actor_id=$1'
  const sessionScope = targetId
    ? '(c.actor_id=$1 OR a.id IN (SELECT id FROM target_attempts))'
    : 'c.actor_id=$1'
  const rows = await client.query<{
    running: number
    queued: number
    held_slots: number
    held_lanes: number
  }>(
    `WITH ${targetAttempts} drained AS (
       SELECT s.session_state, a.state AS attempt_state,
         EXISTS (SELECT 1 FROM public.agent_session_parked p WHERE p.attempt_id=s.attempt_id) AS parked
       FROM public.agent_session s
       JOIN public.processing_attempt a ON a.id=s.attempt_id
       JOIN public.command c ON c.id=a.command_id
       WHERE ${sessionScope} AND a.profile_id=$2)
     SELECT
       (SELECT count(*)::int FROM drained
         WHERE session_state IN ('running','cancelling')) AS running,
       (SELECT count(*)::int FROM drained
         WHERE session_state IN ('queued','waiting_for_capacity')
           AND attempt_state NOT IN ('cancelled','superseded') AND NOT parked) AS queued,
       (SELECT count(*)::int FROM public.agent_slot
         WHERE ${heldScope} AND attempt_id IS NOT NULL) AS held_slots,
       (SELECT count(*)::int FROM public.processing_lane
         WHERE ${heldScope} AND attempt_id IS NOT NULL) AS held_lanes`,
    targetId ? [actorId, DRAINED_PROFILE, targetId] : [actorId, DRAINED_PROFILE],
  )
  const row = rows.rows[0]
  return {
    running: row.running,
    queued: row.queued,
    heldSlots: row.held_slots,
    heldLanes: row.held_lanes,
  }
}

/** The drain is complete exactly when the actor retains no `/3` work, fence or no fence. */
export function drainComplete(work: RetainedVmWork) {
  return work.running === 0 && work.queued === 0 && work.heldSlots === 0 && work.heldLanes === 0
}

/** The retained work and the setting that drains it; counts only. */
function drainFields(work: RetainedVmWork) {
  return {
    running: work.running,
    queued: work.queued,
    held_slots: work.heldSlots,
    held_lanes: work.heldLanes,
    setting: 'INTAKE_VM_AGENT_DRAIN',
  }
}

/** A switched start or activation refused while the actor retains `/3` work, which it names. */
export class DrainIncomplete extends IntakeError {
  readonly code = 'vm_agent_drain_incomplete'
}

/**
 * The admission prerequisite of a switched start (design, "Admission after the drain"): refuses
 * while the actor retains `/3` work, whether the fence was never set, is set and incomplete, or was
 * set by an earlier launch, naming the work and the drain setting.
 */
export async function requireDrainComplete(
  client: Pool | PoolClient,
  actorId: string,
  targetId?: string,
) {
  const work = await retainedVmWork(client, actorId, targetId)
  if (!drainComplete(work)) {
    throw new DrainIncomplete('vm_agent_drain_incomplete', { context: drainFields(work) })
  }
}

/**
 * Admit a switched child after all earlier work drains. If a finished earlier session can
 * still receive chat or evidence, fence its wakes even when the operator switched directly.
 * The exclusive key orders admission against a /3 boundary already requeueing an attempt.
 */
export async function admitSwitchedChild(pool: Pool, actorId: string, child: FenceSetter) {
  await transaction(pool, async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, $2))', [
      drainKey(actorId),
      DRAIN_FENCE_SEED,
    ])
    await requireDrainComplete(client, actorId)
    await client.query(
      `INSERT INTO public.agent_vm_drain_fence(actor_id,set_by)
       SELECT $1::uuid,$2 WHERE EXISTS (
         SELECT 1 FROM public.processing_attempt a JOIN public.command c ON c.id=a.command_id
         WHERE c.actor_id=$1 AND a.profile_id=$3)
       ON CONFLICT (actor_id) DO NOTHING`,
      [actorId, child, DRAINED_PROFILE],
    )
    if (child === 'worker') {
      await stampDrainCompleted(client, actorId)
    }
  })
}

/**
 * Stamps a set fence completed, once, at the first switched worker start that passed the
 * admission check. The row stays as the record. False when there was nothing to stamp.
 */
export async function stampDrainCompleted(client: Pool | PoolClient, actorId: string) {
  const stamped = await client.query(
    `UPDATE public.agent_vm_drain_fence SET completed_at=now()
     WHERE actor_id=$1 AND completed_at IS NULL`,
    [actorId],
  )
  return stamped.rowCount === 1
}

/** A queued, unparked `/3` attempt that may be stranded: its batch, lot and stage. */
interface StrandedCandidate {
  attempt_id: string
  batch_id: string
  subject_id: string | null
  stage: string
}

/**
 * The drain's parking pass, independent of dispatch: the resume sweep skips paused and archived
 * batches, so a queued `/3` attempt there whose workflow already ended never reaches the fenced
 * claim. Each candidate is decided under its batch row's lock, which a pause, an unpause, an
 * archive and the claim (shared) also take, so it is parked or claimed, never both. Returns the
 * attempts it parked. Without a fence it parks nothing.
 */
export async function parkStrandedAttempts(pool: Pool, config: ProcessingConfig) {
  const candidates = await pool.query<StrandedCandidate>(
    `SELECT s.attempt_id, a.batch_id, j.subject_id, j.stage
     FROM public.agent_session s
     JOIN public.processing_attempt a ON a.id=s.attempt_id
     JOIN public.processing_job j ON j.id=a.job_id
     JOIN public.command c ON c.id=a.command_id
     JOIN public.capture_batch b ON b.id=a.batch_id
     WHERE c.actor_id=$1 AND a.profile_id=$2 AND s.session_state='queued'
       AND a.state NOT IN ('cancelled','superseded')
       AND NOT EXISTS (SELECT 1 FROM public.agent_session_parked p WHERE p.attempt_id=s.attempt_id)
       AND (b.archived OR j.stage='inventory'
         OR EXISTS (SELECT 1 FROM public.agent_batch_pause q WHERE q.batch_id=a.batch_id))
     ORDER BY s.attempt_id`,
    [config.actorId, DRAINED_PROFILE],
  )
  const parked: string[] = []
  for (const candidate of candidates.rows) {
    const reason = await transaction(pool, (client) => parkIfStranded(client, config, candidate))
    if (reason) {
      parked.push(candidate.attempt_id)
    }
  }
  return parked
}

/** Decides one candidate again under its batch's lock and the fence, and parks it if it can't run. */
async function parkIfStranded(
  client: PoolClient,
  config: ProcessingConfig,
  candidate: StrandedCandidate,
): Promise<ParkReason | undefined> {
  if (!(await drainFenced(client, config.actorId, DRAINED_PROFILE))) {
    return undefined
  }
  await lockBatchNoKey(client, candidate.batch_id)
  // A fresh statement under the lock: one that waited for a Resume or an archive to commit would
  // still see the pause row from its own snapshot.
  const batches = await client.query<{ archived: boolean; paused: boolean }>(
    `SELECT b.archived, EXISTS (SELECT 1 FROM public.agent_batch_pause q WHERE q.batch_id=b.id) AS paused
     FROM public.capture_batch b WHERE b.id=$1`,
    [candidate.batch_id],
  )
  const session = await client.query<{ session_state: string; attempt_state: string }>(
    `SELECT s.session_state, a.state AS attempt_state FROM public.agent_session s
     JOIN public.processing_attempt a ON a.id=s.attempt_id WHERE s.attempt_id=$1
     FOR UPDATE OF s`,
    [candidate.attempt_id],
  )
  const current = session.rows[0]
  const stillQueued =
    current?.session_state === 'queued' &&
    current.attempt_state !== 'cancelled' &&
    current.attempt_state !== 'superseded'
  if (!stillQueued || (await sessionParked(client, candidate.attempt_id))) {
    return undefined
  }
  const reason = await strandedReason(client, candidate, batches.rows[0])
  if (reason) {
    await parkSession(client, candidate.attempt_id, reason)
  }
  return reason
}

/** Why a queued `/3` attempt can't run now, as the claim would find it, or undefined. */
async function strandedReason(
  client: PoolClient,
  candidate: StrandedCandidate,
  batch: { archived: boolean; paused: boolean },
): Promise<ParkReason | undefined> {
  if (batch.archived) {
    return 'archived'
  }
  if (batch.paused) {
    return 'paused'
  }
  const gated =
    candidate.stage === 'inventory' &&
    candidate.subject_id !== null &&
    !(await successorsCurrent(client, candidate.batch_id, candidate.subject_id))
  return gated ? 'inventory_gate' : undefined
}

/**
 * Logs the drain's progress for the operator, once per change: the retained work while it waits,
 * then `vm_agent_drain_complete` once there is none. Only while the fence is set.
 */
export function drainProgressReporter(pool: Pool, actorId: string, log: EventLog) {
  let last = ''
  return async () => {
    if (!(await drainFenceSet(pool, actorId))) {
      return
    }
    const work = await retainedVmWork(pool, actorId)
    const event = drainComplete(work) ? 'vm_agent_drain_complete' : 'vm_agent_drain_waiting'
    const fields = drainFields(work)
    const seen = JSON.stringify({ event, ...fields })
    if (seen !== last) {
      last = seen
      log.write(event, fields)
    }
  }
}

/**
 * Refuses a start of a build without the drain on an actor whose fence is set: it could neither
 * finish the drain nor ignore the fence without queueing `/3` work again. Writes nothing.
 */
export async function refuseFenceWithoutDrain(pool: Pool, actorId: string, enabled: boolean) {
  if (!enabled && (await drainFenceSet(pool, actorId))) {
    throw new Error('vm_agent_drain_fence_unsupported')
  }
}

/** Whether the actor's fence is set, for the worker's drain passes. */
export async function drainFenceSet(pool: Pool, actorId: string) {
  const rows = await pool.query('SELECT 1 FROM public.agent_vm_drain_fence WHERE actor_id=$1', [
    actorId,
  ])
  return rows.rowCount === 1
}
