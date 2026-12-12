import type { Pool, PoolClient } from 'pg'
import type { CaptureSnapshotDto, SealedMatchDto } from '@invimport/contracts'
import { MEDIA_INPUT_MAX_VERSIONS, validate } from '@invimport/contracts'
import { canonical } from '@invimport/contracts/json'
import { transaction } from '#/db/database.ts'
import { appendEvent } from '#/db/authority.ts'
import { lockCaptureForInputs } from '#/capture/repository.ts'
import { prepareMediaTransaction } from '#/media/transaction.ts'
import { decodeMediaInputs } from '#/media/inputs.ts'
import { MediaInputUnavailableError } from '#/media/input-errors.ts'
import type { LockedMediaInputs } from '#/media/locked-inputs.ts'
import { lotsPerSession, readAgentSettings } from '#/agents/settings.ts'
import { resolveSelection } from '#/agents/resolve-selection.ts'
import type { ProcessingConfig } from './attempts.ts'
import { reserveProcessingMedia, reservedMediaFor } from './media.ts'
import { lockMediaInputScopes } from '#/media/locked-inputs.ts'
import { ProcessingError, processingSubjectScope } from './model.ts'
import { sealedMatchFor } from './match-outcome.ts'
import { matchGate } from './match/gate.ts'
import { pinsOf } from './match/queue.ts'
import { decodeIdentity, lockMatch, sameBinding } from './match/state.ts'
import { pinnedIdentityCurrent } from './stable-identity.ts'
import { configuredInputVersion } from './stage-policy.ts'
import { isSessionProfile, type SessionProfileId } from './session-policy.ts'
import {
  createLotGroupAttempt,
  prepareSessionAttempt,
  type GroupMemberInput,
} from './session-attempts.ts'
import type { LotGroupStage } from './lot-groups.ts'
import { endUnclaimedLot, settleFailedGroup } from './lot-work.ts'
import { IntakeError } from '#/errors/intake-error.ts'
import type { EventLog } from '#/events/log.ts'
import { keyedFailureRun, type KeyedFailureRun } from '#/events/failure-run.ts'

/** A claim pass, or one batch stage's claim in it, failed; the next pass retries it. */
export class LotClaimFailed extends IntakeError {
  readonly code = 'lot_claim_failed'
}

/** A failed group's lots could not be settled; the next pass retries them. */
export class FailedGroupSettleFailed extends IntakeError {
  readonly code = 'failed_group_settle_failed'
}

/** The claim sweep's failure runs, kept by the session worker across passes. */
export interface LotClaimRuns {
  /** Keyed by (batch, stage) pair, or `SCAN` for the read of waiting pairs. */
  claim: KeyedFailureRun<'lot_claim_retrying', 'lot_claim_recovered'>
  /** Keyed by attempt, or `SCAN` for the read of failed groups. */
  settle: KeyedFailureRun<'failed_group_retrying', 'failed_group_recovered'>
}

export function lotClaimRuns(log: EventLog): LotClaimRuns {
  return {
    claim: keyedFailureRun(log, { failed: 'lot_claim_retrying', recovered: 'lot_claim_recovered' }),
    settle: keyedFailureRun(log, {
      failed: 'failed_group_retrying',
      recovered: 'failed_group_recovered',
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

interface QueuedLot {
  id: string
  subject_id: string
  generation: string
  retry_match: SealedMatchDto | null
  /** The step's instructions saved when the lot was queued; null for none. */
  step_instructions: string | null
}

interface Candidate {
  jobId: string
  /** The queue entry the claim read, so neither its claim nor a failure changes a newer one. */
  generation: string
  lotId: string
  pins: string[]
  match: SealedMatchDto
  mode: string
  media: LockedMediaInputs
  versions: readonly string[]
  parentInputId: string | null
  stepInstructions: string | null
}

/**
 * Claims unclaimed `/7` lot jobs into lot groups: per batch and stage, oldest first, the lots Match
 * allows now, all in one mode and queued with the same step instructions, up to the stage's
 * lots-per-session cap and the media input limits, each sealed with what it is allowed under now
 * and the step text it was queued with. A durable sweep: a lot left unclaimed by a restart
 * is taken by the next pass. Runs on the session worker's `agent_writer` connection. A failure is
 * recorded on the sweep's runs and retried next pass, never thrown. Returns the groups created.
 */
export async function claimLotGroups(
  writerPool: Pool,
  config: ProcessingConfig,
  runs: LotClaimRuns,
) {
  const profileId = config.profileId
  if (
    !profileId ||
    !isSessionProfile(profileId) ||
    configuredInputVersion(config) !== 'bench-intake-input/7'
  ) {
    return 0
  }
  await settleFailedGroups(writerPool, config, runs.settle)
  // Every pair the actor has waiting, so pairs Match holds never keep a ready pair out of a pass.
  let pairs
  try {
    pairs = await writerPool.query<{ batch_id: string; stage: LotGroupStage }>(
      `SELECT j.batch_id, j.stage FROM public.processing_job j
       JOIN public.capture_batch b ON b.id=j.batch_id
       WHERE j.state='unclaimed' AND j.stage IN ('research','images') AND NOT b.archived
         AND b.actor_id=$1 AND b.target_id=$2 AND b.target_context_id=$3
         AND NOT EXISTS (SELECT 1 FROM public.agent_batch_pause p WHERE p.batch_id=j.batch_id)
       GROUP BY j.batch_id, j.stage ORDER BY min(j.unclaimed_since), j.batch_id, j.stage`,
      [config.actorId, config.targetId, config.targetContextId],
    )
  } catch (error) {
    runs.claim.failed(SCAN, { error: new LotClaimFailed('lot_claim_failed', { cause: error }) })
    return 0
  }
  runs.claim.left(SCAN, 'succeeded')
  let created = 0
  for (const pair of pairs.rows) {
    let failed = false
    for (let round = 0; round < GROUPS_PER_PAIR; round += 1) {
      // One pair that fails is retried next pass; it never stops the others.
      try {
        const result = await transaction(writerPool, (client) =>
          claimGroup(client, config, profileId, pair.batch_id, pair.stage),
        ).catch(async (error: unknown) => {
          if (!(error instanceof UnsealableLot)) {
            throw error
          }
          await failUnsealable(writerPool, config, pair.batch_id, error)
          return 'ended' as const
        })
        if (!result) {
          break
        }
        if (result === 'created') {
          created += 1
        }
      } catch (error) {
        failed = true
        runs.claim.failed(pairKey(pair), {
          error: new LotClaimFailed('lot_claim_failed', {
            cause: error,
            context: { batch_id: pair.batch_id, stage: pair.stage },
          }),
        })
        break
      }
    }
    if (!failed) {
      runs.claim.left(pairKey(pair), 'succeeded')
    }
  }
  await departMissing(runs.claim, pairs.rows.map(pairKey), (missing) =>
    owedClaims(writerPool, missing),
  )
  runs.claim.endOfPass()
  return created
}

/**
 * One group for a batch's stage, under the batch's capture lock, which Start, cancel and regroup
 * take too: a cancel that wins leaves no unclaimed job to take, and one that loses finds the job
 * naming its attempt. Returns whether a group was created.
 */
async function claimGroup(
  client: PoolClient,
  config: ProcessingConfig,
  profileId: SessionProfileId,
  batchId: string,
  stage: LotGroupStage,
) {
  await prepareMediaTransaction(client)
  // One claimer per batch and stage at a time; another pass finding it taken leaves it to that
  // one rather than queueing behind its sealing.
  const free = await client.query<{ free: boolean }>(
    `SELECT pg_try_advisory_xact_lock(hashtextextended('bench-lot-claim/1:' || $1 || ':' || $2, 0)) AS free`,
    [batchId, stage],
  )
  if (!free.rows[0]?.free) {
    return false
  }
  const capture = await lockCaptureForInputs(client, config, batchId)
  if (capture.snapshot.archived) {
    return false
  }
  const jobs = await client.query<QueuedLot>(
    `SELECT id, subject_id, queue_generation::text AS generation, retry_match, step_instructions
     FROM public.processing_job j
     WHERE batch_id=$1 AND stage=$2 AND state='unclaimed'
       AND NOT EXISTS (
         SELECT 1 FROM public.agent_slot s
         JOIN public.processing_attempt_lot prior ON prior.attempt_id=s.attempt_id
         JOIN public.processing_attempt a ON a.id=s.attempt_id
         WHERE prior.job_id=j.id AND (
           a.state IN ('failed','cancelled','superseded') OR NOT EXISTS (
             SELECT 1 FROM public.processing_attempt_lot peer
             WHERE peer.attempt_id=s.attempt_id AND peer.state='active'
           )
         )
       )
     ORDER BY unclaimed_since, id`,
    [batchId, stage],
  )
  if (!jobs.rows.length) {
    return false
  }
  const settings = await readAgentSettings(client, config, false)
  if (profileId !== 'synthetic-session/1' && !resolveSelection(settings, stage)) {
    return false
  }
  const cap = lotsPerSession(settings, stage)
  const retired = new Set(
    capture.snapshot.lots.filter((lot) => lot.retired === true).map((lot) => lot.id),
  )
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
  if (!chosen.length) {
    return false
  }
  let lotIds = chosen.map((candidate) => candidate.lotId)
  // The command pins the group's whole media scope, the union of its lots' scopes.
  const scope = [
    ...new Set(lotIds.flatMap((lotId) => processingSubjectScope(capture.snapshot, lotId))),
  ].sort()
  // Each lot's scope fitted alone; if their union doesn't fit one input, the first lot goes alone.
  await client.query('SAVEPOINT group_media')
  let groupMedia: LockedMediaInputs | undefined
  try {
    ;[groupMedia] = await lockMediaInputScopes(client, config, batchId, [scope])
  } catch (error) {
    if (!(error instanceof MediaInputUnavailableError)) {
      throw error
    }
    await client.query('ROLLBACK TO SAVEPOINT group_media')
    chosen.splice(1)
    lotIds = [chosen[0].lotId]
    ;[groupMedia] = await lockMediaInputScopes(client, config, batchId, [
      processingSubjectScope(capture.snapshot, chosen[0].lotId),
    ])
  }
  // Jobs after media, in the global lock order; the batch lock already orders every writer.
  await client.query(
    `SELECT 1 FROM public.processing_job WHERE id = ANY($1::uuid[]) AND state='unclaimed'
     ORDER BY id FOR UPDATE`,
    [chosen.map((candidate) => candidate.jobId)],
  )
  const members: GroupMemberInput[] = []
  for (const candidate of chosen) {
    const prepared = await sealLot(candidate.jobId, candidate.generation, () =>
      prepareSessionAttempt(
        client,
        config,
        profileId,
        capture.snapshot,
        { id: candidate.jobId, subject_id: candidate.lotId, stage },
        candidate.media,
        {
          lockSettings: false,
          settings,
          pinnedProposalIds: candidate.pins,
          inputVersion: 'bench-intake-input/7',
          match: candidate.match,
          group: { lot_ids: lotIds, lots_per_session: cap },
          queuedStep: { text: candidate.stepInstructions },
        },
      ),
    )
    members.push({
      job: { id: candidate.jobId, subject_id: candidate.lotId, stage },
      media: candidate.media,
      prepared,
      parentInputId: candidate.parentInputId,
    })
  }
  // A claim is always a group, of one lot or several (Mitch's decision, 2026-12-01).
  await createLotGroupAttempt(
    client,
    config,
    profileId,
    capture.snapshot,
    stage,
    cap,
    members,
    groupMedia!,
    chosen.map((candidate) => ({ jobId: candidate.jobId, generation: candidate.generation })),
  )
  await appendEvent(client, capture.streamId, 'processing_changed', { batch_id: batchId })
  return 'created' as const
}

/**
 * Whether Match lets the lot's stage start now, and with what: its outcome and mode, the identity
 * it is pinned to and the lot's media. A lot Match holds, whose identity isn't current or whose
 * media isn't ready stays unclaimed; one whose own media is over the limits fails, and one whose
 * stage the outcome skips ends.
 */
async function claimable(
  client: PoolClient,
  config: ProcessingConfig,
  snapshot: CaptureSnapshotDto,
  stage: LotGroupStage,
  job: QueuedLot,
): Promise<Candidate | 'superseded' | 'failed' | undefined> {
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
  const inputs = decodeMediaInputs(
    Buffer.from(media.manifest, 'utf8'),
    Buffer.from(media.manifestDigest, 'hex'),
  )
  const parent = await client.query<{ input_id: string }>(
    `SELECT m.input_id FROM public.processing_attempt_lot m JOIN public.processing_attempt a ON a.id=m.attempt_id
     WHERE m.job_id=$1 ORDER BY m.joined_at DESC,a.number DESC,m.attempt_id DESC LIMIT 1`,
    [job.id],
  )
  return {
    jobId: job.id,
    generation: job.generation,
    lotId: job.subject_id,
    pins,
    match,
    mode: canonical(match.mode).toString(),
    media,
    versions: inputs.versions.map((version) => version.versionId),
    parentInputId: parent.rows[0]?.input_id ?? null,
    stepInstructions: job.step_instructions,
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
    failed = await writerPool.query<{ attempt_id: string; batch_id: string }>(
      `SELECT DISTINCT a.id AS attempt_id, a.batch_id FROM public.processing_attempt a
       JOIN public.processing_attempt_lot m ON m.attempt_id=a.id AND m.state='active'
       JOIN public.processing_job j ON j.id=m.job_id AND j.current_attempt_id=a.id
       JOIN public.capture_batch b ON b.id=a.batch_id
       WHERE a.state='failed' AND NOT b.archived AND j.stage IN ('research','images')
         AND EXISTS (SELECT 1 FROM public.processing_lot_group g WHERE g.attempt_id=a.id)
         AND b.actor_id=$1 AND b.target_id=$2 AND b.target_context_id=$3
       ORDER BY 1 LIMIT $4`,
      [config.actorId, config.targetId, config.targetContextId, PAIRS_PER_PASS],
    )
  } catch (error) {
    run.failed(SCAN, {
      error: new FailedGroupSettleFailed('failed_group_settle_failed', { cause: error }),
    })
    return
  }
  run.left(SCAN, 'succeeded')
  for (const row of failed.rows) {
    // One batch's failure is retried next pass; it never stops another's, or the claims.
    await transaction(writerPool, async (client) => {
      await prepareMediaTransaction(client)
      const capture = await lockCaptureForInputs(client, config, row.batch_id)
      await settleFailedGroup(client, config, row.attempt_id)
      await appendEvent(client, capture.streamId, 'processing_changed', {
        batch_id: row.batch_id,
      })
    }).then(
      () => run.left(row.attempt_id, 'succeeded'),
      (error: unknown) =>
        run.failed(row.attempt_id, {
          error: new FailedGroupSettleFailed('failed_group_settle_failed', {
            cause: error,
            context: { batch_id: row.batch_id, attempt_id: row.attempt_id },
          }),
        }),
    )
  }
  await departMissing(
    run,
    failed.rows.map((row) => row.attempt_id),
    (missing) => owedSettles(writerPool, missing),
  )
  run.endOfPass()
}

/**
 * Failed keys the scan no longer returned leave the run as `gone` once `owed`, a fresh read of
 * the ones still waiting, leaves them out. Paused or archived work still waits, so its key stays.
 * An unreadable answer leaves every key failing; the next pass asks again.
 */
async function departMissing(
  run: Pick<LotClaimRuns['claim'], 'keys' | 'left'>,
  scanned: string[],
  owed: (missing: string[]) => Promise<Set<string>>,
) {
  const missing = run.keys().filter((key) => key !== SCAN && !scanned.includes(key))
  if (!missing.length) {
    return
  }
  const waiting = await owed(missing).catch(() => undefined)
  if (!waiting) {
    return
  }
  for (const key of missing) {
    if (!waiting.has(key)) {
      run.left(key, 'gone')
    }
  }
}

/** The failed (batch, stage) pairs that still have a job waiting to be claimed. */
async function owedClaims(pool: Pool, missing: string[]) {
  const batches = [...new Set(missing.map((key) => key.split(':')[0]))]
  const result = await pool.query<{ batch_id: string; stage: string }>(
    `SELECT DISTINCT batch_id::text AS batch_id, stage FROM public.processing_job
     WHERE state='unclaimed' AND batch_id::text = ANY($1::text[])`,
    [batches],
  )
  return new Set(result.rows.map(pairKey))
}

/** The failed attempts still failed with an active lot: not settled by another pass, nor superseded. */
async function owedSettles(pool: Pool, missing: string[]) {
  const result = await pool.query<{ attempt_id: string }>(
    `SELECT DISTINCT a.id::text AS attempt_id FROM public.processing_attempt a
     JOIN public.processing_attempt_lot m ON m.attempt_id=a.id AND m.state='active'
     JOIN public.processing_job j ON j.id=m.job_id AND j.current_attempt_id=a.id
     WHERE a.state='failed' AND a.id::text = ANY($1::text[])`,
    [missing],
  )
  return new Set(result.rows.map((row) => row.attempt_id))
}

/** A lot whose own input is over the retained-input limits, which no group can carry. */
class UnsealableLot extends IntakeError {
  readonly code = 'lot_input_unsealable'

  constructor(
    readonly jobId: string,
    readonly generation: string,
  ) {
    super('lot_input_unsealable')
  }
}

/** Seals one lot's input; a lot over the input limits fails the claim as `UnsealableLot`. */
async function sealLot<T>(jobId: string, generation: string, seal: () => Promise<T>): Promise<T> {
  try {
    return await seal()
  } catch (error) {
    if (error instanceof ProcessingError && error.code === 'processing_input_capacity') {
      throw new UnsealableLot(jobId, generation)
    }
    throw error
  }
}

/** Fails the unclaimed entry whose input couldn't be sealed, in its own transaction. */
async function failUnsealable(
  writerPool: Pool,
  config: ProcessingConfig,
  batchId: string,
  lot: UnsealableLot,
) {
  await transaction(writerPool, async (client) => {
    await prepareMediaTransaction(client)
    const capture = await lockCaptureForInputs(client, config, batchId)
    await endQueuedLot(
      client,
      batchId,
      capture.streamId,
      { id: lot.jobId, generation: lot.generation },
      'failed',
    )
  })
}

/** Notify Processing readers in the transaction that ended this queue generation. */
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
