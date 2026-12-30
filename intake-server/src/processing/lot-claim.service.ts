import type { Pool, PoolClient } from 'pg'
import type { AgentSettingsDto, CaptureSnapshotDto, SealedMatchDto } from '@invimport/contracts'
import { MEDIA_INPUT_MAX_VERSIONS, validate } from '@invimport/contracts'
import { canonical } from '@invimport/contracts/json'
import { transaction } from '#/db/database.ts'
import { appendEvent } from '#/db/authority.ts'
import { streamHeads } from '#/db/stream.repository.ts'
import { lockCaptureForInputs } from '#/capture/capture.service.ts'
import { prepareMediaTransaction } from '#/media/transaction.ts'
import { decodeMediaInputs } from '#/media/inputs.service.ts'
import { MediaInputUnavailableError } from '#/media/input-errors.ts'
import type { LockedMediaInputs } from '#/media/locked-inputs.service.ts'
import { lotsPerSession, readAgentSettings } from '#/agents/settings.service.ts'
import { sessionSlotsToSpare } from '#/agents/session/slots.service.ts'
import { resolveSelection } from '#/agents/resolve-selection.ts'
import type { ProcessingConfig } from './attempts/attempts.service.ts'
import { reserveProcessingMedia, reservedMediaFor } from './media.service.ts'
import { lockMediaInputScopes } from '#/media/locked-inputs.service.ts'
import { ProcessingError, processingSubjectScope, waitingInputBlocker } from './model.ts'
import { sealedMatchFor } from './match-outcome.ts'
import { matchGate } from './match/gate.service.ts'
import { effectiveMatch } from './match/modes.service.ts'
import { selectInputManifest } from './inputs.repository.ts'
import { decodeSessionInput } from './session-input.ts'
import { pinsOf } from './match/identity.service.ts'
import { decodeIdentity, lockMatch, sameBinding } from './match/state.service.ts'
import { pinnedIdentityCurrent } from './stable-identity.service.ts'
import type { SessionProfileId } from './sessions/session-policy.ts'
import {
  createLotGroupAttempt,
  prepareSessionAttempt,
  type GroupMemberInput,
  type SealedSessionInput,
} from './sessions/session-attempts.service.ts'
import { endUnclaimedLot, restartFinishedLot, settleFailedGroup } from './lot-work.service.ts'
import { preclaimRestartRefusal, subjectRetired } from './start-fresh-eligibility.service.ts'
import { IntakeError } from '#/errors/intake-error.ts'
import { keyedFailureRun, type KeyedFailureRun } from '#/events/failure-run.ts'
import {
  lockUnclaimedJobs,
  selectAnyUnclaimedJob,
  selectRecentlyUnclaimedJob,
  selectUnclaimedBatchStages,
  tryLockLotClaim,
} from './jobs/lot-jobs.repository.ts'
import {
  selectLatestMemberInput,
  selectClaimableJobs,
  selectFailedGroups,
  selectNoticedFinishedLots,
} from './attempts/attempts.repository.ts'
import { type LotGroupStage, QueuedLot } from './model.ts'
import { restartLooks, type RestartLooks } from './restart-looks.ts'
import { clock, type Clock } from '#/time/clock.ts'

/** A claim pass, or one batch stage's claim in it, failed; the next pass retries it. */
export class LotClaimFailed extends IntakeError {
  readonly code = 'lot_claim_failed'
}

/** A failed group's lots could not be settled; the next pass retries them. */
export class FailedGroupSettleFailed extends IntakeError {
  readonly code = 'failed_group_settle_failed'
}

/** A finished lot could not be started again for its notice; the next pass retries it. */
export class FinishedLotRestartFailed extends IntakeError {
  readonly code = 'finished_lot_restart_failed'
}

/** The claim sweep's failure runs, kept by the session worker across passes. */
export interface LotClaimRuns {
  /** Keyed by (batch, stage) pair, or `SCAN` for the read of waiting pairs. */
  claim: KeyedFailureRun
  /** Keyed by attempt, or `SCAN` for the read of failed groups. */
  settle: KeyedFailureRun
  /** Keyed by lot job, or `SCAN` for the read of finished lots with a notice. */
  restart: KeyedFailureRun
  /** The finished lots with a notice that couldn't be sealed when last looked at. */
  looks: RestartLooks
}

export function lotClaimRuns(time: Pick<Clock, 'now'> = clock): LotClaimRuns {
  return {
    looks: restartLooks(time),
    claim: keyedFailureRun({
      failed: 'lot_claim_retrying',
      recovered: 'lot_claim_recovered',
    }),
    settle: keyedFailureRun({
      failed: 'failed_group_retrying',
      recovered: 'failed_group_recovered',
    }),
    restart: keyedFailureRun({
      failed: 'finished_lot_retrying',
      recovered: 'finished_lot_recovered',
    }),
  }
}

/** The key of a sweep's own read, as opposed to one piece of work it found. */
const SCAN = 'scan'

function pairKey(pair: { batch_id: string; stage: string }) {
  return `${pair.batch_id}:${pair.stage}`
}

/** How many (batch, stage) pairs one pass claims for, and groups per pair. */
const PAIRS_PER_PASS = 500
const GROUPS_PER_PAIR = 10

/** A stage's lots that become ready within this long of each other share a session. */
export const LOT_CLAIM_QUIET_PERIOD_MS = 20_000

/**
 * A lot that has waited this long no longer waits for the quiet period, so another lot queued
 * again and again can't keep it unclaimed. Three quiet periods still group lots that arrive in a run.
 */
export const LOT_CLAIM_MAX_WAIT_MS = 3 * LOT_CLAIM_QUIET_PERIOD_MS

/** When the claim seals a group, apart from what its lots allow. */
export interface LotClaimPacing {
  /** How long a stage's queue must go without a new lot before a group under the cap is sealed. */
  quietMs: number
  /** How long a lot waits, at most, for its stage's queue to go quiet. */
  maxWaitMs: number
  /** How many more sessions could take a slot if they were queued now. */
  slotsToSpare: (client: PoolClient, config: ProcessingConfig) => Promise<number>
}

/** The session worker's pacing. */
export const WORKER_CLAIM_PACING: LotClaimPacing = {
  quietMs: LOT_CLAIM_QUIET_PERIOD_MS,
  maxWaitMs: LOT_CLAIM_MAX_WAIT_MS,
  slotsToSpare: sessionSlotsToSpare,
}

interface Candidate {
  jobId: string
  /** The queue entry the claim read, so neither its claim nor a failure changes a newer one. */
  generation: string
  lotId: string
  waitedMs: number
  pins: string[]
  match: SealedMatchDto
  mode: string
  media: LockedMediaInputs
  versions: readonly string[]
  parentInputId: string | null
  stepInstructions: string | null
}

/**
 * Claims unclaimed lot jobs into lot groups: per batch and stage, oldest first, the lots Match
 * allows now, all in one mode and queued with the same step instructions, up to the stage's
 * lots-per-session cap and the media input limits, each sealed with what it is allowed under now
 * and the step text it was queued with. A group is sealed only once `pacing` lets it (see
 * `groupPace`), because sealing fixes its lots. A durable sweep: a lot left unclaimed by a restart
 * is taken by the next pass. Runs on the session worker's `agent_writer` connection. A failure is
 * recorded on the sweep's runs and retried next pass, never thrown. Returns the groups created.
 */
export async function claimLotGroups(
  writerPool: Pool,
  config: ProcessingConfig,
  runs: LotClaimRuns,
  pacing: LotClaimPacing = WORKER_CLAIM_PACING,
) {
  const profileId = config.profileId
  await settleFailedGroups(writerPool, config, runs.settle)
  await restartFinishedLots(writerPool, config, runs)
  // Every pair the actor has waiting, so pairs Match holds never keep a ready pair out of a pass.
  let pairs
  try {
    pairs = await selectUnclaimedBatchStages(
      writerPool,
      config.actorId,
      config.targetId,
      config.targetContextId,
    )
  } catch (error) {
    runs.claim.failed(SCAN, { error: new LotClaimFailed('lot_claim_failed', { cause: error }) })
    return 0
  }
  runs.claim.succeeded(SCAN)
  let created = 0
  for (const pair of pairs.rows) {
    const key = pairKey(pair)
    let progressed = false
    for (let round = 0; round < GROUPS_PER_PAIR; round += 1) {
      // One pair that fails is retried next pass; it never stops the others.
      try {
        const result = await transaction(writerPool, (client) =>
          claimGroup(client, config, profileId, pair.batch_id, pair.stage, pacing),
        )
        if (result === 'idle' && !progressed) {
          // Nothing is left to claim, so a failure on this pair no longer waits on anything.
          runs.claim.gone(key)
        }
        if (result === 'idle' || result === 'waiting') {
          break
        }
        progressed = true
        if (result === 'created') {
          created += 1
        }
      } catch (error) {
        runs.claim.failed(key, {
          error: new LotClaimFailed('lot_claim_failed', {
            cause: error,
            context: { batch_id: pair.batch_id, stage: pair.stage },
          }),
        })
        progressed = false
        break
      }
    }
    if (progressed) {
      runs.claim.succeeded(key, { batch_id: pair.batch_id, stage: pair.stage })
    }
  }
  return created
}

/**
 * One group for a batch's stage, under the batch's capture lock, which Start, cancel and regroup
 * take too: a cancel that wins leaves no unclaimed job to take, and one that loses finds the job
 * naming its attempt. Returns `created` or `ended` for committed progress, `idle` when no job
 * waits, and `waiting` when jobs wait but none can be claimed now (taken, archived, no provider,
 * or held back by `pacing`).
 */
async function claimGroup(
  client: PoolClient,
  config: ProcessingConfig,
  profileId: SessionProfileId,
  batchId: string,
  stage: LotGroupStage,
  pacing: LotClaimPacing,
) {
  await prepareMediaTransaction(client)
  // One claimer per batch and stage at a time; another pass finding it taken leaves it to that
  // one rather than queueing behind its sealing.
  const free = await tryLockLotClaim(client, batchId, stage)
  if (!free.rows[0]?.free) {
    return 'waiting' as const
  }
  // TODO(#809): a batch archived since the scan throws batch_archived here instead of waiting.
  const capture = await lockCaptureForInputs(client, config, batchId)
  if (capture.snapshot.archived) {
    return 'waiting' as const
  }
  const jobs = await selectClaimableJobs(client, batchId, stage)
  if (!jobs.rows.length) {
    // Jobs an earlier session's slot still holds wait for that slot; only an empty queue is idle.
    const held = await selectAnyUnclaimedJob(client, batchId, stage)
    return held.rows.length ? ('waiting' as const) : ('idle' as const)
  }
  const settings = await readAgentSettings(client, config, false)
  if (!runnable(config, settings, stage)) {
    return 'waiting' as const
  }
  const cap = lotsPerSession(settings, stage)
  const pace = await groupPace(client, config, pacing, batchId, stage)
  if (pace === 'wait') {
    return 'waiting' as const
  }

  // Oldest first, so the first of any of them says whether one has waited out the bound.
  const needsFullGroup = (oldestWaitedMs: number) =>
    pace === 'full' && oldestWaitedMs < pacing.maxWaitMs

  // Fewer rows than the cap can't fill a group, so a pace that needs a full one waits here.
  if (jobs.rows.length < cap && needsFullGroup(jobs.rows[0].waited_ms)) {
    return 'waiting' as const
  }
  const retired = new Set(capture.snapshot.lots.filter((lot) => lot.retired).map((lot) => lot.id))
  const chosen: Candidate[] = []
  const versions = new Set<string>()
  for (const job of jobs.rows) {
    if (chosen.length >= cap) {
      break
    }
    const candidate = retired.has(job.subject_id)
      ? 'superseded'
      : await claimable(client, config, capture.snapshot, stage, job)
    // Publish last and finish this transaction. The next pass takes its own media locks.
    if (candidate === 'superseded' || candidate === 'failed') {
      await endQueuedLot(client, batchId, capture.streamId, job, candidate)
      return 'ended' as const
    }
    if (!candidate || (chosen.length && !sameGroupTerms(chosen[0], candidate))) {
      continue
    }
    // The group's combined media stays within one input's limits; this lot waits for another.
    const combined = new Set([...versions, ...candidate.versions])
    if (chosen.length && combined.size > MEDIA_INPUT_MAX_VERSIONS) {
      continue
    }
    chosen.push(candidate)
    for (const version of candidate.versions) {
      versions.add(version)
    }
  }
  // Asked again of the chosen lots: one that Match or its inputs hold back must not end the
  // quiet period for the others, however long it has waited.
  if (!chosen.length || (chosen.length < cap && needsFullGroup(chosen[0].waitedMs))) {
    return 'waiting' as const
  }
  await client.query('SAVEPOINT group_inputs')

  const seal = (lots: readonly Candidate[]) =>
    sealGroup(client, config, profileId, capture.snapshot, { stage, cap, settings }, lots)

  let lots: readonly Candidate[] = chosen
  let group = await seal(lots)
  while ('refused' in group && lots.length > 1) {
    // Together they are over a limit each may be within alone. The oldest lot goes alone if it was
    // refused, and with the rest if not: a refused lot waits until it is the oldest.
    await client.query('ROLLBACK TO SAVEPOINT group_inputs')
    // Fewer lots are short of a full group, so they wait out the quiet period like any others.
    if (needsFullGroup(chosen[0].waitedMs)) {
      return 'waiting' as const
    }
    const { refused } = group
    lots = refused.includes(chosen[0]) ? [chosen[0]] : lots.filter((lot) => !refused.includes(lot))
    group = await seal(lots)
  }

  if ('refused' in group) {
    // Over the input limits, so it fails in this transaction: the batch lock still held keeps an
    // edit that would make it fit from landing first.
    await client.query('ROLLBACK TO SAVEPOINT group_inputs')
    const lot = { id: chosen[0].jobId, generation: chosen[0].generation }
    await endQueuedLot(client, batchId, capture.streamId, lot, 'failed')
    return 'ended' as const
  }
  // A claim is always a group, of one lot or several (Mitch's decision, 2026-12-01).
  await createLotGroupAttempt(
    client,
    config,
    profileId,
    capture.snapshot,
    stage,
    cap,
    group.members,
    group.media,
    lots.map((candidate) => ({ jobId: candidate.jobId, generation: candidate.generation })),
  )
  await appendEvent(client, capture.streamId, 'processing_changed', { batch_id: batchId })
  return 'created' as const
}

/**
 * Locks the lots' media and jobs and seals an input for each. Gives the lots refused instead when
 * the group is over a limit: the first for their combined media, or each whose own input, which
 * names every lot of the group, is too large.
 */
async function sealGroup(
  client: PoolClient,
  config: ProcessingConfig,
  profileId: SessionProfileId,
  snapshot: CaptureSnapshotDto,
  { stage, cap, settings }: { stage: LotGroupStage; cap: number; settings: AgentSettingsDto },
  lots: readonly Candidate[],
): Promise<{ media: LockedMediaInputs; members: GroupMemberInput[] } | { refused: Candidate[] }> {
  const lotIds = lots.map((candidate) => candidate.lotId)
  // The command pins the group's whole media scope, the union of its lots' scopes.
  const scope = [
    ...new Set(lotIds.flatMap((lotId) => processingSubjectScope(snapshot, lotId))),
  ].sort()
  let media: LockedMediaInputs
  try {
    ;[media] = await lockMediaInputScopes(client, config, snapshot.id, [scope])
  } catch (error) {
    if (lots.length > 1 && error instanceof MediaInputUnavailableError) {
      return { refused: [lots[0]] }
    }
    throw error
  }
  // Jobs after media, in the global lock order; the batch lock already orders every writer.
  await lockUnclaimedJobs(
    client,
    lots.map((candidate) => candidate.jobId),
  )
  const members: GroupMemberInput[] = []
  const refused: Candidate[] = []
  for (const candidate of lots) {
    const job = { id: candidate.jobId, subject_id: candidate.lotId, stage }
    let prepared: SealedSessionInput
    try {
      prepared = await prepareSessionAttempt(
        client,
        config,
        profileId,
        snapshot,
        job,
        candidate.media,
        {
          lockSettings: false,
          settings,
          pinnedProposalIds: candidate.pins,
          match: candidate.match,
          group: { lot_ids: lotIds, lots_per_session: cap },
          queuedStep: { text: candidate.stepInstructions },
        },
      )
    } catch (error) {
      if (error instanceof ProcessingError && error.code === 'processing_input_capacity') {
        refused.push(candidate)
        continue
      }

      throw error
    }
    members.push({ job, media: candidate.media, prepared, parentInputId: candidate.parentInputId })
  }
  return refused.length ? { refused } : { media, members }
}

/**
 * What the pass may seal for the stage: nothing (`wait`) while no session sealed now could take a
 * slot, only a full group (`full`) while a lot joined the queue within the quiet period, unless
 * the group's oldest lot has waited `maxWaitMs`, and otherwise any group. A sealed group takes no
 * more lots, so waiting lets lots that become ready seconds apart, or while every slot is busy,
 * share a session.
 */
async function groupPace(
  client: PoolClient,
  config: ProcessingConfig,
  pacing: LotClaimPacing,
  batchId: string,
  stage: LotGroupStage,
) {
  const spare = await pacing.slotsToSpare(client, config)
  if (spare <= 0) {
    return 'wait' as const
  }
  if (pacing.quietMs <= 0) {
    return 'any' as const
  }
  const recent = await selectRecentlyUnclaimedJob(client, batchId, stage, pacing.quietMs)
  return recent.rows.length ? ('full' as const) : ('any' as const)
}

/**
 * Whether Match lets the lot's stage start now, and with what: its outcome and mode, the identity
 * it is pinned to and the lot's media. A lot Match holds, whose identity isn't current or whose
 * media isn't ready stays unclaimed, and so does one whose inputs no session can take until the
 * operator changes them; one whose own media is over the limits fails, and one whose stage the
 * outcome skips ends.
 */
async function claimable(
  client: PoolClient,
  config: ProcessingConfig,
  snapshot: CaptureSnapshotDto,
  stage: LotGroupStage,
  job: QueuedLot,
): Promise<Candidate | 'superseded' | 'failed' | undefined> {
  const work = await sealable(client, config, snapshot, stage, job)
  if (!work || typeof work === 'string') {
    return work
  }
  const inputs = decodeMediaInputs(
    Buffer.from(work.media.manifest, 'utf8'),
    Buffer.from(work.media.manifestDigest, 'hex'),
  )
  const parent = await selectLatestMemberInput(client, job.id)
  return {
    ...work,
    jobId: job.id,
    generation: job.generation,
    lotId: job.subject_id,
    waitedMs: job.waited_ms,
    mode: canonical(work.match.mode).toString(),
    versions: inputs.versions.map((version) => version.versionId),
    parentInputId: parent.rows[0]?.input_id ?? null,
    stepInstructions: job.step_instructions,
  }
}

/** What `claimable` asks of a lot, queued yet or not, and what its input would be sealed with. */
async function sealable(
  client: PoolClient,
  config: ProcessingConfig,
  snapshot: CaptureSnapshotDto,
  stage: LotGroupStage,
  job: Pick<QueuedLot, 'subject_id' | 'retry_match'>,
): Promise<Pick<Candidate, 'pins' | 'match' | 'media'> | 'superseded' | 'failed' | undefined> {
  const row = await lockMatch(client, job.subject_id)
  if (!row) {
    return undefined
  }
  const gate = await matchGate(client, job.subject_id, stage)
  // A stage the outcome skips never runs: its queue entry ends.
  if (!gate.allowed && gate.reason === 'skipped') {
    return 'superseded'
  }
  if (!gate.allowed || !gate.outcome || !gate.binding) {
    return undefined
  }
  const pins = pinsOf(decodeIdentity(row))
  if (pins.length && !(await pinnedIdentityCurrent(client, pins))) {
    return undefined
  }
  const match: SealedMatchDto = {
    ...sealedMatchFor(gate.outcome.outcome, stage, gate.binding),
    identity_revision: row.identityRevision.toString(),
  }
  // A retry under the same authorization keeps its effective mode. A later Match decision
  // can authorize different work, even when settlement raced the failed group's cleanup.
  const retained = job.retry_match
  if (retained) {
    validate('SealedMatch', retained)
    if (
      retained.outcome?.revision === match.outcome?.revision &&
      retained.identity_revision === match.identity_revision &&
      sameBinding(retained.binding, match.binding)
    ) {
      if (retained.mode.stage !== stage) {
        throw new Error('retry_stage_mismatch')
      }
      match.mode = retained.mode
    }
  }
  let media: LockedMediaInputs
  try {
    media = reservedMediaFor(
      await reserveProcessingMedia(client, config, snapshot, [job.subject_id]),
      job.subject_id,
    )
  } catch (error) {
    // The attachment may be what puts the media over the limits, so it waits for that to clear.
    if (error instanceof MediaInputUnavailableError && error.partAttachment) {
      return undefined
    }
    // A lot whose own media is over one input's limits can never be claimed: it fails, as a
    // one-lot session over them always has, and Start fresh retries it once it fits.
    if (error instanceof MediaInputUnavailableError && error.reason !== 'not_ready') {
      return 'failed'
    }
    if (error instanceof MediaInputUnavailableError || error instanceof ProcessingError) {
      return undefined
    }
    throw error
  }
  // The input is sealed from this snapshot and media, so a change after this check can't undo it.
  const descriptor = { manifest: media.manifest, sha256: media.manifestDigest }
  if (waitingInputBlocker(snapshot, job.subject_id, descriptor)) {
    return undefined
  }
  return { pins, match, media }
}

/** Whether a provider is on for the stage, so a session could run it. */
function runnable(config: ProcessingConfig, settings: AgentSettingsDto, stage: LotGroupStage) {
  return (
    config.profileId === 'synthetic-session/1' || resolveSelection(settings, stage) !== undefined
  )
}

/**
 * Whether one session could take the lot's inputs as they are now, sealed as its claim would seal
 * them. False only when they are over a limit, and undefined while anything else keeps its input
 * from being sealed, since nothing then says whether it fits. Takes media locks, so it comes before
 * any job lock.
 */
async function fitsSession(
  client: PoolClient,
  config: ProcessingConfig,
  snapshot: CaptureSnapshotDto,
  lot: {
    jobId: string
    lotId: string
    stage: LotGroupStage
    match: SealedMatchDto | undefined
    stepText: string | undefined
  },
): Promise<boolean | undefined> {
  const work = await sealable(client, config, snapshot, lot.stage, {
    subject_id: lot.lotId,
    retry_match: lot.match ?? null,
  })
  if (!work || typeof work === 'string') {
    return work === 'failed' ? false : undefined
  }
  const settings = await readAgentSettings(client, config, false)
  if (!runnable(config, settings, lot.stage)) {
    return undefined
  }
  try {
    await prepareSessionAttempt(
      client,
      config,
      config.profileId,
      snapshot,
      { id: lot.jobId, subject_id: lot.lotId, stage: lot.stage },
      work.media,
      {
        lockSettings: false,
        settings,
        pinnedProposalIds: work.pins,
        superseding: true,
        match: work.match,
        group: { lot_ids: [lot.lotId], lots_per_session: lotsPerSession(settings, lot.stage) },
        queuedStep: { text: lot.stepText ?? null },
      },
    )
    return true
  } catch (error) {
    if (error instanceof ProcessingError && error.code === 'processing_input_capacity') {
      return false
    }
    throw error
  }
}

/**
 * Whether a lot can join a group: the same mode, and the same step text as queued, so a session
 * never mixes guidance from either side of an edit. A lot with none groups only with lots with none.
 */
function sameGroupTerms(first: Candidate, candidate: Candidate) {
  return candidate.mode === first.mode && candidate.stepInstructions === first.stepInstructions
}

/**
 * Settles the lots of groups whose session failed, each in its own transaction under its batch's
 * capture lock: finished lots keep their output, the others are requeued once (`settleFailedGroup`).
 */
async function settleFailedGroups(
  writerPool: Pool,
  config: ProcessingConfig,
  run: LotClaimRuns['settle'],
) {
  // A group of one, sealed by a claim, is a one-lot session on its own lineage: its input names
  // its group. An archived batch's failed work waits until it is resumed.
  let failed
  try {
    failed = await selectFailedGroups(
      writerPool,
      config.actorId,
      config.targetId,
      config.targetContextId,
      PAIRS_PER_PASS,
    )
  } catch (error) {
    run.failed(SCAN, {
      error: new FailedGroupSettleFailed('failed_group_settle_failed', { cause: error }),
    })
    return
  }
  run.succeeded(SCAN)
  for (const row of failed.rows) {
    // One batch's failure is retried next pass; it never stops another's, or the claims.
    await transaction(writerPool, async (client) => {
      await prepareMediaTransaction(client)
      const capture = await lockCaptureForInputs(client, config, row.batch_id)
      // TODO(#810): a group whose members all left meanwhile settles nothing but still recovers.
      await settleFailedGroup(client, config, row.attempt_id)
      await appendEvent(client, capture.streamId, 'processing_changed', {
        batch_id: row.batch_id,
      })
    }).then(
      () => run.succeeded(row.attempt_id, { batch_id: row.batch_id, attempt_id: row.attempt_id }),
      (error: unknown) =>
        run.failed(row.attempt_id, {
          error: new FailedGroupSettleFailed('failed_group_settle_failed', {
            cause: error,
            context: { batch_id: row.batch_id, attempt_id: row.attempt_id },
          }),
        }),
    )
  }
}

/**
 * Starts each lot again that a failed group had finished, once its output is no longer in force
 * and it has an unread notice that would wake a session (`wakingInboxItem`), whenever that came:
 * before the failed turn, during it or since. While the output is in force the lot is left alone,
 * because queueing it would hide that output. A lot gives up its attempt only in the transaction
 * that sealed its input and found that it fits. One that can't be sealed yet stays Done, and later
 * passes leave it out until something may have changed (`restartLooks`).
 */
async function restartFinishedLots(
  writerPool: Pool,
  config: ProcessingConfig,
  { restart: run, looks }: Pick<LotClaimRuns, 'restart' | 'looks'>,
) {
  let noticed
  let settings
  let heads
  try {
    noticed = (await selectNoticedFinishedLots(writerPool, config)).rows
    looks.keep(noticed.map((lot) => lot.job_id))
    if (!noticed.length) {
      run.succeeded(SCAN)
      return
    }
    // Read before any look, so a change made during one is seen by the next pass.
    settings = await readAgentSettings(writerPool, config)
    const streams = await streamHeads(writerPool, [...new Set(noticed.map((lot) => lot.stream_id))])
    heads = new Map(streams.map((stream) => [stream.id, stream.head]))
  } catch (error) {
    run.failed(SCAN, {
      error: new FinishedLotRestartFailed('finished_lot_restart_failed', { cause: error }),
    })
    return
  }

  run.succeeded(SCAN)
  for (const { job_id: jobId, batch_id: batchId, stream_id: streamId, stage } of noticed) {
    const basis = { head: heads.get(streamId), settings: settings.revision }
    if (!runnable(config, settings, stage) || !looks.due(jobId, basis)) {
      continue
    }

    const context = { batch_id: batchId, job_id: jobId }
    await transaction(writerPool, (client) => restartOne(client, config, batchId, jobId)).then(
      (settled) => {
        if (!settled) {
          looks.record(jobId, basis)
        }

        run.succeeded(jobId, context)
      },
      (error: unknown) =>
        run.failed(jobId, {
          error: new FinishedLotRestartFailed('finished_lot_restart_failed', {
            cause: error,
            context,
          }),
        }),
    )
  }
}

/** Queues or fails one finished lot with a notice. False when it has to stay as it is for now. */
async function restartOne(
  client: PoolClient,
  config: ProcessingConfig,
  batchId: string,
  jobId: string,
) {
  await prepareMediaTransaction(client)
  const capture = await lockCaptureForInputs(client, config, batchId)
  // Read again under the lock: Match or another pass may have queued it since.
  const lot = (await selectNoticedFinishedLots(client, config, jobId)).rows[0]
  if (
    !lot ||
    subjectRetired(capture.snapshot, lot.lot_id) ||
    (await preclaimRestartRefusal(client, lot.lot_id, lot.stage))
  ) {
    return false
  }

  const member = { jobId, lotId: lot.lot_id, inputId: lot.input_id }
  const { rows } = await selectInputManifest(client, lot.input_id)
  const input = decodeSessionInput(rows[0].manifest_bytes, rows[0].manifest_digest)
  const match = await effectiveMatch(
    client,
    lot.attempt_id,
    'match' in input ? input.match : undefined,
    lot.lot_id,
  )
  const fits = await fitsSession(client, config, capture.snapshot, {
    ...member,
    stage: lot.stage,
    match,
    stepText: input.stage_instructions,
  })
  // Match queues a lot itself when its outcome moves, unless its media can't be used then. Start
  // fresh refuses work under an earlier outcome, so such a lot is never left Failed: it is queued
  // as Match would have, or waits here until it fits.
  const moved = !(await matchGate(client, lot.lot_id, lot.stage, match)).allowed
  if (fits === undefined || (moved && !fits)) {
    return false
  }

  await restartFinishedLot(client, config, lot.attempt_id, member, { fits, unlimited: moved })
  await appendEvent(client, capture.streamId, 'processing_changed', { batch_id: batchId })
  return true
}

/** Notify Processing readers in the transaction that ended this queue generation. */
// TODO(#1644): a lot that fails here has no attempt, so Processing doesn't list it.
async function endQueuedLot(
  client: PoolClient,
  batchId: string,
  streamId: string,
  job: Pick<QueuedLot, 'id' | 'generation'>,
  state: 'failed' | 'superseded',
) {
  if (await endUnclaimedLot(client, job.id, state, job.generation)) {
    await appendEvent(client, streamId, 'processing_changed', { batch_id: batchId })
  }
}
