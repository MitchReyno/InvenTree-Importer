import { sql, type AnyColumn, type SQL } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import type { FenceSetter, ParkReason, StrandedCandidate } from './model.ts'

export function selectDrainFence(client: PoolClient, actorId: string) {
  return client.query('SELECT 1 FROM public.agent_vm_drain_fence WHERE actor_id=$1', [actorId])
}

export function insertDrainFence(client: PoolClient, actorId: string, setBy: FenceSetter) {
  return client.query(
    `INSERT INTO public.agent_vm_drain_fence(actor_id,set_by) VALUES($1,$2)
     ON CONFLICT (actor_id) DO NOTHING`,
    [actorId, setBy],
  )
}

export function insertParkedSession(client: PoolClient, attemptId: string, reason: ParkReason) {
  return client.query(
    `INSERT INTO public.agent_session_parked(attempt_id,reason) VALUES($1,$2)
     ON CONFLICT (attempt_id) DO NOTHING`,
    [attemptId, reason],
  )
}

export function insertDrainTurn(client: PoolClient, attemptId: string, turn: string) {
  return client.query(
    `INSERT INTO public.agent_session_drain_turn(attempt_id,turn) VALUES($1,$2)
     ON CONFLICT (attempt_id) DO NOTHING`,
    [attemptId, turn],
  )
}

export function selectTurnInboxWithheld(client: PoolClient, attemptId: string) {
  return client.query(
    `SELECT 1 FROM public.agent_session_drain_turn d
     JOIN public.agent_session s ON s.attempt_id=d.attempt_id
     WHERE d.attempt_id=$1 AND d.turn <= s.turn_count`,
    [attemptId],
  )
}

export function selectSessionParked(client: PoolClient, attemptId: string) {
  return client.query('SELECT 1 FROM public.agent_session_parked WHERE attempt_id=$1', [attemptId])
}

export function selectRetainedVmWork(
  client: PoolClient | Pool,
  actorId: string,
  drainedProfile: string,
  targetId: string | undefined,
) {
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
  return client.query<{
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
    targetId ? [actorId, drainedProfile, targetId] : [actorId, drainedProfile],
  )
}

export function insertSwitchedChildFence(
  client: PoolClient,
  actorId: string,
  child: FenceSetter,
  drainedProfile: 'shared-vm-agent/3',
) {
  return client.query(
    `INSERT INTO public.agent_vm_drain_fence(actor_id,set_by)
       SELECT $1::uuid,$2 WHERE EXISTS (
         SELECT 1 FROM public.processing_attempt a JOIN public.command c ON c.id=a.command_id
         WHERE c.actor_id=$1 AND a.profile_id=$3)
       ON CONFLICT (actor_id) DO NOTHING`,
    [actorId, child, drainedProfile],
  )
}

export function updateDrainCompleted(client: PoolClient | Pool, actorId: string) {
  return client.query(
    `UPDATE public.agent_vm_drain_fence SET completed_at=now()
     WHERE actor_id=$1 AND completed_at IS NULL`,
    [actorId],
  )
}

export function selectStrandedAttempts(
  pool: Pool,
  actorId: string,
  drainedProfile: 'shared-vm-agent/3',
) {
  return pool.query<StrandedCandidate>(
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
    [actorId, drainedProfile],
  )
}

export function selectBatchHold(client: PoolClient, candidateBatchId: string) {
  return client.query<{ archived: boolean; paused: boolean }>(
    `SELECT b.archived, EXISTS (SELECT 1 FROM public.agent_batch_pause q WHERE q.batch_id=b.id) AS paused
     FROM public.capture_batch b WHERE b.id=$1`,
    [candidateBatchId],
  )
}

export function lockStrandedSession(client: PoolClient, candidateAttemptId: string) {
  return client.query<{ session_state: string; attempt_state: string }>(
    `SELECT s.session_state, a.state AS attempt_state FROM public.agent_session s
     JOIN public.processing_attempt a ON a.id=s.attempt_id WHERE s.attempt_id=$1
     FOR UPDATE OF s`,
    [candidateAttemptId],
  )
}

export function selectDrainFenceX(pool: Pool, actorId: string) {
  return pool.query('SELECT 1 FROM public.agent_vm_drain_fence WHERE actor_id=$1', [actorId])
}

/** A query condition: the attempt in `attemptId` is not parked. */
export function notParked(attemptId: AnyColumn): SQL {
  return sql`NOT EXISTS (SELECT 1 FROM public.agent_session_parked p WHERE p.attempt_id=${attemptId})`
}

/** Held by every reader of the actor's fence, so a fence being set waits for them. */
export function lockDrainFenceShared(client: PoolClient, key: string, seed: number) {
  return client.query('SELECT pg_advisory_xact_lock_shared(hashtextextended($1, $2))', [key, seed])
}

export function lockDrainFence(client: PoolClient, key: string, seed: number) {
  return client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, $2))', [key, seed])
}
