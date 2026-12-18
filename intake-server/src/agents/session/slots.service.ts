import { recordCredentialTurn } from '../agent-readiness.repository.ts'
import type { CredentialKind } from '../credentials/credential-holds.repository.ts'
import { clock } from '#/time/clock.ts'
import { drainFenced } from '#/agents/vm-drain.service.ts'
import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { transaction } from '#/db/database.ts'
import { workerRunsProfiles } from './worker-profiles.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { DEFAULT_SESSION_CONCURRENCY } from '#/agents/settings.service.ts'
import { requireSupervisorFence, type SupervisorFence } from '#/agents/supervisor-fence.service.ts'
import { IntakeError } from '#/errors/intake-error.ts'
import {
  attemptJob,
  attemptStateForShare,
  groupedCurrentMember,
  jobCurrentAttemptForShare,
  heldLaneAttempts,
  attemptsNotSealedFor,
  attemptsSealedFor,
} from '#/processing/reads.service.ts'
import { selectSessionLimit } from '#/agents/settings.repository.ts'
import {
  insertSlots,
  lockActorSlots,
  lockFreeSlot,
  lockTurnSlot,
  selectAttemptSlot,
  selectClaimedSlotCount,
  selectQueuedAhead,
  selectQueuedSession,
  updateSlotClaimed,
  updateSlotReleased,
  updateSlotTurn,
  updateTurnChild,
} from './slots.repository.ts'

export const MAX_SESSION_SLOTS = 8

async function sessionLimit(client: PoolClient, config: ProcessingConfig) {
  const rows = await selectSessionLimit(
    client,
    config.actorId,
    config.targetId,
    config.targetContextId,
  )
  return rows[0]?.limit ?? DEFAULT_SESSION_CONCURRENCY
}

/**
 * The slots no session holds now: the limit, lowered by the turns the agent VM holds when
 * `vmCapacity` is given, less the claimed slots and the `/1` lane holders.
 */
async function unclaimedSlots(
  client: PoolClient,
  config: ProcessingConfig,
  vmCapacity?: () => number,
) {
  const occupied = await selectClaimedSlotCount(client, config.actorId)
  const lane = await heldLaneAttempts(client, config.actorId)
  const settingLimit = await sessionLimit(client, config)
  const limit = vmCapacity === undefined ? settingLimit : Math.min(settingLimit, vmCapacity())
  return limit - occupied[0].count - lane.length
}

/**
 * How many more sessions could take a slot now if they were queued now: the unclaimed slots less
 * the queued sessions already waiting for one. A read that takes no lock, so the lot claim can
 * leave lots unsealed while a session sealed for them could not start; `claimSessionSlot` still
 * decides each start.
 */
export async function sessionSlotsToSpare(client: PoolClient, config: ProcessingConfig) {
  const free = await unclaimedSlots(client, config)
  if (free <= 0) {
    return 0
  }
  // An attempt that doesn't exist yet queues behind every session waiting now.
  const waiting = await queuedAhead(client, config, randomUUID())
  return Math.max(0, free - waiting.length)
}

/**
 * Claims a slot for a queued session, or returns false to keep it queued. Claims for one actor
 * are serialized, the limit is read on each claim, a `/1` lane holder counts as one slot, and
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
  await lockActorSlots(client, `agent-slots:${config.actorId}`)
  const held = await selectAttemptSlot(client, attemptId)
  if (held.length) {
    return true
  }
  await insertSlots(
    client,
    Array.from({ length: MAX_SESSION_SLOTS }, (_, slotIndex) => ({
      actorId: config.actorId,
      slotIndex,
    })),
  )
  const free = await unclaimedSlots(client, config, vmCapacity)
  if (free <= 0) {
    return false
  }
  if ((await queuedAhead(client, config, attemptId)).length >= free) {
    return false
  }
  const slots = await lockFreeSlot(client, config.actorId)
  if (!slots.length) {
    return false
  }
  await updateSlotClaimed(client, attemptId, clock.wallNow(), config.actorId, slots[0].slotIndex)
  return true
}

/**
 * The queued sessions without a slot that a claim of `attemptId` lets go first: those before it
 * in `claimOrder` that could take a slot now.
 */
// TODO(#753): without the fence other profiles' queued work still holds a place ahead.
export async function queuedAhead(client: PoolClient, config: ProcessingConfig, attemptId: string) {
  const mine = await selectQueuedSession(client, attemptId)
  // During the drain, work this worker can't claim holds no place ahead of work it can.
  const runs = workerRunsProfiles(config.profileId)
  const drainOnly = (await drainFenced(client, config.actorId, config.profileId ?? ''))
    ? 'only' in runs
      ? attemptsSealedFor(runs.only)
      : attemptsNotSealedFor(runs.except)
    : undefined
  const lot = mine[0] === undefined || mine[0].subjectId !== null
  const ahead = await selectQueuedAhead(
    client,
    config.actorId,
    config.targetId,
    config.targetContextId,
    drainOnly,
    lot,
    mine[0]?.queuedAt ?? null,
    attemptId,
  )
  return ahead.map((row) => row.attemptId)
}

/** Only settlement or a confirmed reap frees a slot, and its turn's record goes with it. */
export async function releaseSessionSlot(client: PoolClient, attemptId: string) {
  await updateSlotReleased(client, attemptId)
}

/**
 * Records the turn a claim started on its slot, in the claim's transaction: nothing outside the
 * worker has started yet, so every slot this build holds says what a restart must confirm.
 */
export async function recordSlotTurn(client: PoolClient, attemptId: string, turn: bigint) {
  await updateSlotTurn(client, turn, 'none', attemptId)
}

/** What a turn is about to start outside its worker: a host process, or a command to the VM. */
export type MountedCredential = CredentialKind & { version_id: string }
export type TurnChild = { kind: 'host' } | { kind: 'vm'; command: string }

/** Another change holds the turn's slot row (`55P03`), so the turn is put back rather than wait. */
export class SlotLockBusy extends IntakeError {
  readonly code = 'slot_lock_busy'
}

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
  const attempts = await attemptJob(client, attemptId)
  if (!attempts.length) {
    return false
  }
  const jobs = await jobCurrentAttemptForShare(client, attempts[0].jobId)
  const locked = await attemptStateForShare(client, attemptId)
  // A lot group runs while any lot still names it, whichever lot anchors it.
  const current =
    jobs[0]?.currentAttemptId === attemptId ||
    ((await groupedCurrentMember(client, attemptId)).rowCount ?? 0) > 0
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
  const slot = await lockTurnSlot(client, attemptId, turn.toString()).catch((error: unknown) => {
    throw (error as { code?: string }).code === '55P03'
      ? new SlotLockBusy('slot_lock_busy', { cause: error })
      : error
  })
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
  mounted?: { binding: ProcessingConfig; credential: MountedCredential },
) {
  await transaction(pool, async (client) => {
    await requireSupervisorFence(client, fence, 'ownership')
    if (!(await attemptStillRunning(client, attemptId))) {
      throw new TurnAttemptNotRunning()
    }
    const recorded = await updateTurnChild(
      client,
      child.kind,
      child.kind === 'vm' ? child.command : null,
      attemptId,
      turn,
    )
    if (!recorded.length) {
      throw new Error('turn_child_unrecorded')
    }
    if (mounted) {
      const { binding, credential } = mounted
      await recordCredentialTurn(
        client,
        binding,
        attemptId,
        turn,
        credential,
        credential.version_id,
      )
    }
  })
}
