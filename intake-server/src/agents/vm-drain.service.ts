import type { Pool, PoolClient } from 'pg'
import { lockDrainFence, lockDrainFenceShared } from './vm-drain.repository.ts'
import { transaction } from '#/db/database.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { successorsCurrent } from '#/processing/stable-identity.service.ts'
import { IntakeError } from '#/errors/intake-error.ts'
import type { EventLog } from '#/events/log.ts'
import { log } from '#/events/log.ts'
import { lockBatchNoKey } from '#/capture/reads.service.ts'
import {
  insertDrainFence,
  insertDrainTurn,
  insertParkedSession,
  insertSwitchedChildFence,
  lockStrandedSession,
  selectBatchHold,
  selectDrainFence,
  selectRetainedVmWork,
  selectSessionParked,
  selectStrandedAttempts,
  selectTurnInboxWithheld,
  updateDrainCompleted,
} from './vm-drain.repository.ts'
import { FenceSetter, ParkReason, StrandedCandidate } from './model.ts'

/**
 * The `shared-vm-agent/3` cutover's drain (design, "State for the cutover"): a persisted fence per
 * actor that every boundary creating or requeueing a `/3` attempt reads, the parked mark on queued
 * `/3` attempts that can't run under it, and the completion check derived from retained work.
 */

/** The profile the cutover drains. */
export const DRAINED_PROFILE = 'shared-vm-agent/3'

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
  await lockDrainFenceShared(client, drainKey(actorId), DRAIN_FENCE_SEED)
  const rows = await selectDrainFence(client, actorId)
  return rows.rowCount === 1
}

/**
 * Sets the actor's fence at a drain start. Setting it again changes nothing, and nothing clears
 * it: a later start with the setting off leaves it as it is.
 */
export async function setDrainFence(client: PoolClient, actorId: string, setBy: FenceSetter) {
  await lockDrainFence(client, drainKey(actorId), DRAIN_FENCE_SEED)
  await insertDrainFence(client, actorId, setBy)
}

/** Sets a drain start's fence in its own transaction, before the child admits any work. */
export function enterDrain(pool: Pool, actorId: string, setBy: FenceSetter) {
  return transaction(pool, (client) => setDrainFence(client, actorId, setBy))
}

/** Parks a queued `/3` attempt for the upgrade; its input, inbox and turn count are kept. */
export async function parkSession(client: PoolClient, attemptId: string, reason: ParkReason) {
  await insertParkedSession(client, attemptId, reason)
}

/**
 * Records that a `/3` turn was claimed under the fence, in the claim's transaction: it and every
 * later turn of the attempt are given no inbox item. The first such turn is kept.
 */
export async function withholdTurnInbox(client: PoolClient, attemptId: string, turn: bigint) {
  await insertDrainTurn(client, attemptId, turn.toString())
}

/**
 * Whether the attempt's running turn was claimed under the fence, so its inbox is withheld: the
 * session tool server asks this for every read, acknowledgement and pending count.
 */
export async function turnInboxWithheld(client: PoolClient, attemptId: string) {
  const rows = await selectTurnInboxWithheld(client, attemptId)
  return rows.rowCount === 1
}

export async function sessionParked(client: PoolClient, attemptId: string) {
  const rows = await selectSessionParked(client, attemptId)
  return rows.rowCount === 1
}

/**
 * The actor's retained `/3` work, read now: sessions running (or cancelling), sessions queued and
 * not parked whose attempt can still run, and every held slot and lane of the actor, whatever its
 * profile (`agents/held-capacity.service.ts` decides when those are released).
 */
export async function retainedVmWork(
  client: Pool | PoolClient,
  actorId: string,
  targetId?: string,
): Promise<RetainedVmWork> {
  const rows = await selectRetainedVmWork(client, actorId, DRAINED_PROFILE, targetId)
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
    await lockDrainFence(client, drainKey(actorId), DRAIN_FENCE_SEED)
    await requireDrainComplete(client, actorId)
    await insertSwitchedChildFence(client, actorId, child, DRAINED_PROFILE)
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
  const stamped = await updateDrainCompleted(client, actorId)
  return stamped.rowCount === 1
}

/**
 * The drain's parking pass, independent of dispatch: the resume sweep skips paused and archived
 * batches, so a queued `/3` attempt there whose workflow already ended never reaches the fenced
 * claim. Each candidate is decided under its batch row's lock, which a pause, an unpause, an
 * archive and the claim (shared) also take, so it is parked or claimed, never both. Returns the
 * attempts it parked. Without a fence it parks nothing.
 */
export async function parkStrandedAttempts(pool: Pool, config: ProcessingConfig) {
  const candidates = await selectStrandedAttempts(pool, config.actorId, DRAINED_PROFILE)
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
  const batches = await selectBatchHold(client, candidate.batch_id)
  const session = await lockStrandedSession(client, candidate.attempt_id)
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
export function drainProgressReporter(pool: Pool, actorId: string, _log: EventLog) {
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
      log.info({ event, ...fields })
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
  const rows = await selectDrainFence(pool, actorId)
  return rows.rowCount === 1
}
