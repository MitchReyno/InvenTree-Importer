import type { AgentSettingsDto, SealedMatchDto } from '@invimport/contracts'
import { pinsOf } from './match/identity.service.ts'
import { effectiveMatch } from './match/modes.service.ts'
import { decodeIdentity, readMatch } from './match/state.service.ts'
import { decodeSessionInput } from './session-input.ts'
import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import { instructNewSession, withdrawRetiredInstructions } from '#/agents/instructions.service.ts'
import { followRestart, waitingToRestart } from '#/agents/tools/handover.service.ts'
import { readAgentSettings, stepInstructionsFor } from '#/agents/settings.service.ts'
import type { ProcessingConfig } from './attempts/attempts.service.ts'
import type { Stage } from './model.ts'
import { pinnedIdentityCurrent } from './stable-identity.service.ts'
import { supersedeJobAttempts } from './supersede.service.ts'
import {
  attemptMembers,
  endGroupMembership,
  lotGroupOf,
  type LotGroup,
} from './lot-groups.service.ts'
import {
  insertUnclaimedJob,
  selectUnclaimedLotJobs,
  updateJobClaimed,
  updateUnclaimedJobEnded,
  updateDetachedJobSuperseded,
  updateFailedJobAttempt,
  updateFinishedJobFailed,
  updateLeavingJobState,
  updateJobUnclaimed,
} from './jobs/lot-jobs.repository.ts'
import { lockJobWithInput, selectLotInputPins } from './inputs.repository.ts'
import { selectInForceLotProposal } from './proposals.repository.ts'
import {
  selectLastFailedAttempt,
  selectPreviousGroupFailed,
} from './attempts/attempt-lots.repository.ts'
import { MembershipEnd, UnclaimedEnd, type LotMember } from './model.ts'

/**
 * The state machine of a Research or Images lot job (Mitch's decision, 2026-12-01). Every
 * transition of a lot's work goes through here:
 *
 * - queue: the job waits `unclaimed`, with no attempt, under a new queue generation;
 * - claim: a group's attempt takes the entry the claim read, by its generation;
 * - release, finish, cancel, fail: the lot leaves the group holding it, which goes on with its
 *   other lots;
 * - end: an unclaimed entry ends (superseded, cancelled or failed) without ever running;
 * - requeue: a released or failed lot, or a finished one a notice reached after its group failed,
 *   waits unclaimed again, under a new generation.
 *
 * A transition that names a generation applies only while the job still has it, so an effect
 * decided on one queue entry never changes a newer one.
 */

/** A lot job's queue generation when it is first queued. */
const FIRST_QUEUE_GENERATION = 1

interface LotJob {
  id: string
  subject_id: string
  stage: Stage
}

/**
 * Where a queue entry's step instructions come from: the settings saved now (given, or read with
 * or without the row lock), or, for a failed group's automatic retry, the text the lot's failed
 * input sealed (`kept`, null for none).
 */
export type QueuedStepSource =
  { settings?: AgentSettingsDto; lockSettings?: boolean } | { kept: string | null }

/**
 * Queues a lot stage, or requeues it: whatever holds it leaves it (`why`), and it waits
 * unclaimed under the next queue generation, with the step's instructions as queued (`step`),
 * its next conversation's own copies of the saved instructions and none a retired group left
 * pending. Caller holds the job's row lock. Returns the new generation.
 */
export async function queueLotWork(
  client: PoolClient,
  config: ProcessingConfig,
  batchId: string,
  job: LotJob,
  {
    requeue,
    why = 'released',
    retryMatch,
    step = {},
  }: {
    requeue: boolean
    why?: MembershipEnd
    retryMatch?: SealedMatchDto
    step?: QueuedStepSource
  },
) {
  const stepInstructions = await queuedStepInstructions(client, config, job.stage, step)
  let generation: string
  if (requeue) {
    const waiting = await waitingToRestart(client, job.id)
    await supersedeJobAttempts(client, job.id, why)
    const rows = await updateJobUnclaimed(
      client,
      job.id,
      retryMatch ?? null,
      stepInstructions,
      'unclaimed',
    )
    generation = rows.rows[0].generation
    if (waiting) {
      await followRestart(client, job.id, generation)
    }
  } else {
    await insertUnclaimedJob(
      client,
      job.id,
      batchId,
      job.subject_id,
      job.stage,
      stepInstructions,
      'unclaimed',
      FIRST_QUEUE_GENERATION,
    )
    generation = '1'
  }
  await instructNewSession(client, config, batchId, job.id, requeue ? randomUUID() : undefined)
  await withdrawRetiredInstructions(client, job.id)
  return generation
}

/**
 * The step text a queue entry keeps until its group seals it: the source's, or none under
 * `synthetic-session/1`, which seals none, so its lots still group as one.
 */
async function queuedStepInstructions(
  client: PoolClient,
  config: ProcessingConfig,
  stage: Stage,
  step: QueuedStepSource,
): Promise<string | null> {
  if (config.profileId === 'synthetic-session/1') {
    return null
  }
  if ('kept' in step) {
    return step.kept
  }
  const settings =
    step.settings ?? (await readAgentSettings(client, config, step.lockSettings ?? true))
  return stepInstructionsFor(settings, stage) ?? null
}

/**
 * Ends a lot job's unclaimed queue entry without it ever running: the entry with `generation`
 * when given, any unclaimed one otherwise. One that fails after a failed session keeps that
 * session's attempt, so the operator still sees it. Returns whether it ended.
 */
export async function endUnclaimedLot(
  client: PoolClient,
  jobId: string,
  state: UnclaimedEnd,
  generation?: string,
) {
  const ended = await updateUnclaimedJobEnded(client, jobId, state, generation ?? null)
  if (!ended.rowCount) {
    return false
  }
  if (state === 'failed') {
    const last = (await selectLastFailedAttempt(client, jobId)).rows[0]
    if (last) {
      await updateFailedJobAttempt(client, jobId, last.attempt_id)
    }
  }
  return true
}

/** Ends every unclaimed entry of a lot's stages, as a regroup or a skipping outcome does. */
export async function endUnclaimedStages(
  client: PoolClient,
  lotId: string,
  stages: readonly string[],
  state: UnclaimedEnd,
) {
  const jobs = await selectUnclaimedLotJobs(client, lotId, stages)
  for (const job of jobs.rows) {
    await endUnclaimedLot(client, job.id, state)
  }
}

/**
 * Points the claimed entries at their group's attempt. Each must still be the entry the claim
 * read: a cancel or a requeue since then changed its generation, and the claim fails whole.
 */
export async function claimLotWork(
  client: PoolClient,
  attemptId: string,
  entries: readonly { jobId: string; generation: string }[],
) {
  for (const entry of entries) {
    const claimed = await updateJobClaimed(
      client,
      attemptId,
      entry.jobId,
      entry.generation,
      'queued',
    )
    if (claimed.rowCount !== 1) {
      throw new Error('lot_claim_entry_changed')
    }
  }
}

/**
 * A lot leaves the group holding it (`why`) while the group goes on: its membership ends, its
 * questions close, the group is told, and its job, which keeps naming the attempt for its
 * history, no longer follows the attempt's state. Returns whether other lots remain.
 */
export async function leaveGroup(
  client: PoolClient,
  group: LotGroup,
  jobId: string,
  why: MembershipEnd,
  jobState: 'superseded' | 'cancelled' | 'failed' | 'ready' = 'superseded',
  { tell = true }: { tell?: boolean } = {},
) {
  const { peers, ended } = await endGroupMembership(client, group, jobId, why, { tell })
  if (!ended) {
    return peers
  }
  await updateLeavingJobState(client, jobId, group.attemptId, jobState)
  return peers
}

/**
 * Ends a lot's stage because Match skips it: whatever holds it lets it go as finished (a group
 * goes on with its other lots), and its job reads superseded rather than following an attempt
 * it has left.
 */
export async function finishLotWork(client: PoolClient, jobId: string) {
  await supersedeJobAttempts(client, jobId, 'finished')
  await updateDetachedJobSuperseded(client, jobId, 'superseded')
}

/**
 * After a group's session failed (Mitch's decision, 2026-11-30): a lot it finished (a current
 * output of its stage published by this attempt, under the lot's Match outcome and identity
 * now) keeps it and is Done; each other lot is requeued once, unless its previous group failed
 * too, when it stays Failed until Start fresh. Bounded, so a session that keeps failing never
 * starts new billable sessions without end.
 */
export async function settleFailedGroup(
  client: PoolClient,
  config: ProcessingConfig,
  attemptId: string,
) {
  const group = await lotGroupOf(client, attemptId)
  if (!group) {
    return
  }
  for (const member of await attemptMembers(client, attemptId)) {
    if (await finishedIn(client, attemptId, member.lotId)) {
      // A notice it hasn't read, or gets later, starts it again (`restartFinishedLot`).
      await leaveGroup(client, group, member.jobId, 'finished', 'ready', { tell: false })
      continue
    }
    const failedBefore = await previousGroupFailed(client, member.jobId, attemptId)
    await leaveGroup(client, group, member.jobId, 'failed', 'failed', { tell: false })
    if (!failedBefore) {
      await requeueFailedLot(client, config, attemptId, member)
    }
  }
}

/**
 * Starts a lot again that its failed group had finished, because an unread notice has no session
 * to go to: the lot's next one reads it first. The same limit as unfinished work, so notices to a
 * lot whose sessions keep failing never start sessions without end: when its group before this
 * one failed too, finished or not, it is Failed until Start fresh, and keeps its output.
 */
export async function restartFinishedLot(
  client: PoolClient,
  config: ProcessingConfig,
  attemptId: string,
  member: FailedMember,
) {
  if (await previousGroupFailed(client, member.jobId, attemptId, { finished: true })) {
    await updateFinishedJobFailed(client, member.jobId, attemptId, 'failed')
    return
  }
  await requeueFailedLot(client, config, attemptId, member)
}

type FailedMember = Pick<LotMember, 'jobId' | 'lotId' | 'inputId'>

/** Queues a failed group's lot again, in the mode it worked in and with its input's step text. */
async function requeueFailedLot(
  client: PoolClient,
  config: ProcessingConfig,
  attemptId: string,
  member: FailedMember,
) {
  const job = await lockJobWithInput(client, member.jobId, attemptId, member.inputId)
  const row = job.rows[0]
  if (!row) {
    return
  }
  const input = decodeSessionInput(row.manifest_bytes, row.manifest_digest)
  const retryMatch = await effectiveMatch(
    client,
    attemptId,
    'match' in input ? input.match : undefined,
    member.lotId,
  )
  await queueLotWork(
    client,
    config,
    row.batch_id,
    { id: member.jobId, subject_id: row.subject_id, stage: row.stage },
    {
      requeue: true,
      why: 'failed',
      retryMatch,
      step: { kept: input.stage_instructions ?? null },
    },
  )
}

/**
 * Whether the attempt finished the lot: it published the lot's stage output under its Match outcome
 * now, and isn't pinned to a stale proposal that has left the lot's identity. No turn of such an
 * attempt can run again, not even to read what the drop told it, though an identity that says the
 * same keeps its output. The one rule for finished work.
 */
export async function finishedIn(client: PoolClient, attemptId: string, lotId: string) {
  const finished = await selectInForceLotProposal(client, attemptId, lotId)
  if (!finished.rowCount) {
    return false
  }
  const row = await readMatch(client, lotId)
  const held = new Set(row ? pinsOf(decodeIdentity(row)) : [])
  const pins = await selectLotInputPins(client, attemptId, lotId)
  const left = pins.rows.map(({ id }) => id).filter((id) => !held.has(id))
  return pinnedIdentityCurrent(client, left)
}

/**
 * Whether the lot's previous group failed before finishing it, or with `finished` even after. A
 * Start fresh since then queued it under a newer generation, which earns it a retry again.
 */
async function previousGroupFailed(
  client: PoolClient,
  jobId: string,
  attemptId: string,
  { finished = false }: { finished?: boolean } = {},
) {
  const rows = await selectPreviousGroupFailed(client, jobId, attemptId, finished)
  return (rows.rowCount ?? 0) > 0
}
