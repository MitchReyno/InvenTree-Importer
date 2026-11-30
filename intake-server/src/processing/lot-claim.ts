import type { Pool, PoolClient } from 'pg'
import type { CaptureSnapshotDto, SealedMatchDto } from '@invimport/contracts'
import { MEDIA_INPUT_MAX_VERSIONS } from '@invimport/contracts'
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
import { decodeIdentity, lockMatch } from './match/state.ts'
import { pinnedIdentityCurrent } from './stable-identity.ts'
import { configuredInputVersion } from './stage-policy.ts'
import { isSessionProfile, type SessionProfileId } from './session-policy.ts'
import {
  createLotGroupAttempt,
  createSessionAttempt,
  prepareSessionAttempt,
  type GroupMemberInput,
} from './session-attempts.ts'
import type { LotGroupStage } from './lot-groups.ts'
import { settleFailedGroup } from '#/agents/session/group-turn.ts'

/** How many (batch, stage) pairs one pass claims for, and groups per pair. */
const PAIRS_PER_PASS = 500
const GROUPS_PER_PAIR = 10

interface Candidate {
  jobId: string
  /** The queue entry the claim saw, so a failure never ends a newer one. */
  unclaimedSince: string
  lotId: string
  pins: string[]
  match: SealedMatchDto
  mode: string
  media: LockedMediaInputs
  versions: readonly string[]
  parentInputId: string | null
}

/**
 * Claims unclaimed `/7` lot jobs into lot groups: per batch and stage, oldest first, the lots Match
 * allows now, all in one mode, up to the stage's lots-per-session cap and the media input limits,
 * each sealed with what it is allowed under now. A durable sweep: a lot left unclaimed by a restart
 * is taken by the next pass. Runs on the session worker's `agent_writer` connection. Returns the
 * groups created.
 */
export async function claimLotGroups(writerPool: Pool, config: ProcessingConfig) {
  const profileId = config.profileId
  if (
    !profileId ||
    !isSessionProfile(profileId) ||
    configuredInputVersion(config) !== 'bench-intake-input/7'
  ) {
    return 0
  }
  await settleFailedGroups(writerPool, config)
  // Every pair the actor has waiting, so pairs Match holds never keep a ready pair out of a pass.
  const pairs = await writerPool.query<{ batch_id: string; stage: LotGroupStage }>(
    `SELECT j.batch_id, j.stage FROM public.processing_job j
     JOIN public.capture_batch b ON b.id=j.batch_id
     WHERE j.state='unclaimed' AND j.stage IN ('research','images') AND NOT b.archived
       AND b.actor_id=$1 AND b.target_id=$2 AND b.target_context_id=$3
       AND NOT EXISTS (SELECT 1 FROM public.agent_batch_pause p WHERE p.batch_id=j.batch_id)
     GROUP BY j.batch_id, j.stage ORDER BY min(j.unclaimed_since), j.batch_id, j.stage`,
    [config.actorId, config.targetId, config.targetContextId],
  )
  let created = 0
  for (const pair of pairs.rows) {
    for (let round = 0; round < GROUPS_PER_PAIR; round += 1) {
      // One pair that fails is retried next pass; it never stops the others.
      const claimed = await transaction(writerPool, (client) =>
        claimGroup(client, config, profileId, pair.batch_id, pair.stage),
      ).catch(async (error: unknown) => {
        // A lot whose own input can't be sealed fails alone, and the next round claims the rest.
        if (error instanceof UnsealableLot) {
          await failUnsealable(writerPool, error)
          return true
        }
        process.stderr.write(`${JSON.stringify({ event: 'lot_claim_retrying' })}\n`)
        return false
      })
      if (!claimed) {
        break
      }
      created += 1
    }
  }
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
  const jobs = await client.query<{ id: string; subject_id: string; unclaimed_since: string }>(
    `SELECT id, subject_id, unclaimed_since::text AS unclaimed_since FROM public.processing_job
     WHERE batch_id=$1 AND stage=$2 AND state='unclaimed'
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
    // A retired lot's job never runs: it ends here, as a regroup ends a queued one.
    if (retired.has(job.subject_id)) {
      await client.query(
        `UPDATE public.processing_job SET state='superseded', unclaimed_since=NULL, revision=revision+1
         WHERE id=$1`,
        [job.id],
      )
      continue
    }
    const candidate = await claimable(client, config, capture.snapshot, stage, job)
    if (!candidate || (chosen.length && candidate.mode !== chosen[0].mode)) {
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
  }
  // Jobs after media, in the global lock order; the batch lock already orders every writer.
  await client.query(
    `SELECT 1 FROM public.processing_job WHERE id = ANY($1::uuid[]) AND state='unclaimed'
     ORDER BY id FOR UPDATE`,
    [chosen.map((candidate) => candidate.jobId)],
  )
  const members: GroupMemberInput[] = []
  for (const candidate of chosen) {
    const prepared = await sealLot(candidate.jobId, candidate.unclaimedSince, () =>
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
  if (members.length === 1 || !groupMedia) {
    await claimOneLot(client, config, profileId, capture.snapshot, members[0])
  } else {
    await createLotGroupAttempt(
      client,
      config,
      profileId,
      capture.snapshot,
      stage,
      cap,
      members,
      groupMedia,
    )
  }
  await appendEvent(client, capture.streamId, 'processing_changed', { batch_id: batchId })
  return true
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
  job: { id: string; subject_id: string; unclaimed_since: string },
): Promise<Candidate | undefined> {
  const row = await lockMatch(client, job.subject_id)
  if (!row) {
    return undefined
  }
  const gate = await matchGate(client, job.subject_id, stage)
  // A stage the outcome skips never runs: its queue entry ends.
  if (!gate.allowed && gate.reason === 'skipped') {
    await client.query(
      `UPDATE public.processing_job SET state='superseded', unclaimed_since=NULL, revision=revision+1
       WHERE id=$1 AND state='unclaimed'`,
      [job.id],
    )
    return undefined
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
      await client.query(
        `UPDATE public.processing_job SET state='failed', unclaimed_since=NULL, revision=revision+1
         WHERE id=$1 AND state='unclaimed'`,
        [job.id],
      )
      return undefined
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
    `SELECT m.input_id FROM public.processing_attempt_lot m
     WHERE m.job_id=$1 ORDER BY m.joined_at DESC LIMIT 1`,
    [job.id],
  )
  return {
    jobId: job.id,
    unclaimedSince: job.unclaimed_since,
    lotId: job.subject_id,
    pins,
    match,
    mode: canonical(match.mode).toString(),
    media,
    versions: inputs.versions.map((version) => version.versionId),
    parentInputId: parent.rows[0]?.input_id ?? null,
  }
}

/**
 * Settles the lots of groups whose session failed, each in its own transaction under its batch's
 * capture lock: finished lots keep their output, the others are requeued once (`settleFailedGroup`).
 */
async function settleFailedGroups(writerPool: Pool, config: ProcessingConfig) {
  // A group of one, sealed by a claim, is a one-lot session on its own lineage: its input names
  // its group. An archived batch's failed work waits until it is resumed.
  const failed = await writerPool.query<{ attempt_id: string; batch_id: string }>(
    `SELECT DISTINCT a.id AS attempt_id, a.batch_id FROM public.processing_attempt a
     JOIN public.processing_attempt_lot m ON m.attempt_id=a.id AND m.state='active'
     JOIN public.processing_job j ON j.id=m.job_id AND j.current_attempt_id=a.id
     JOIN public.processing_input i ON i.id=m.input_id
     JOIN public.capture_batch b ON b.id=a.batch_id
     WHERE a.state='failed' AND NOT b.archived AND j.stage IN ('research','images')
       AND (EXISTS (SELECT 1 FROM public.processing_lot_group g WHERE g.attempt_id=a.id)
         OR convert_from(i.manifest_bytes,'UTF8')::jsonb ? 'group')
       AND b.actor_id=$1 AND b.target_id=$2 AND b.target_context_id=$3
     ORDER BY 1 LIMIT $4`,
    [config.actorId, config.targetId, config.targetContextId, PAIRS_PER_PASS],
  )
  for (const row of failed.rows) {
    // One batch's failure is retried next pass; it never stops another's, or the claims.
    await transaction(writerPool, async (client) => {
      await prepareMediaTransaction(client)
      const capture = await lockCaptureForInputs(client, config, row.batch_id)
      await settleFailedGroup(client, config, row.attempt_id)
      await appendEvent(client, capture.streamId, 'processing_changed', {
        batch_id: row.batch_id,
      })
    }).catch(() => {
      process.stderr.write(`${JSON.stringify({ event: 'failed_group_retrying' })}\n`)
    })
  }
}

/**
 * A claim that found one lot: a one-lot session on the lot's own lineage, as before groups, so a
 * cap of 1 reproduces one-lot sessions exactly. Its input still names its group of one.
 */
async function claimOneLot(
  client: PoolClient,
  config: ProcessingConfig,
  profileId: SessionProfileId,
  snapshot: CaptureSnapshotDto,
  member: GroupMemberInput,
) {
  const numbers = await client.query<{ next: string }>(
    'SELECT (coalesce(max(number),0)+1)::text AS next FROM public.processing_attempt WHERE job_id=$1',
    [member.job.id],
  )
  const attempt = await createSessionAttempt(
    client,
    config,
    profileId,
    snapshot,
    member.job,
    numbers.rows[0].next,
    member.media,
    member.parentInputId,
    { prepared: member.prepared, inputVersion: 'bench-intake-input/7' },
  )
  await client.query(
    `UPDATE public.processing_job SET current_attempt_id=$1, state='queued', unclaimed_since=NULL,
       revision=revision+1 WHERE id=$2`,
    [attempt.attemptId, member.job.id],
  )
}

/** A lot whose own input is over the retained-input limits, which no group can carry. */
class UnsealableLot extends Error {
  constructor(
    readonly jobId: string,
    readonly unclaimedSince: string,
  ) {
    super('lot_input_unsealable')
  }
}

/** Seals one lot's input; a lot over the input limits fails the claim as `UnsealableLot`. */
async function sealLot<T>(
  jobId: string,
  unclaimedSince: string,
  seal: () => Promise<T>,
): Promise<T> {
  try {
    return await seal()
  } catch (error) {
    if (error instanceof ProcessingError && error.code === 'processing_input_capacity') {
      throw new UnsealableLot(jobId, unclaimedSince)
    }
    throw error
  }
}

/** Fails an unclaimed lot whose input can't be sealed, in its own transaction. */
async function failUnsealable(writerPool: Pool, lot: UnsealableLot) {
  // Only the queue entry the claim saw: a Start since then queued a new one, claimed afresh.
  await writerPool.query(
    `UPDATE public.processing_job SET state='failed', unclaimed_since=NULL, revision=revision+1
     WHERE id=$1 AND state='unclaimed' AND unclaimed_since=$2::timestamptz`,
    [lot.jobId, lot.unclaimedSince],
  )
}
