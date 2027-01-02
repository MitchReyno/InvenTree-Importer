import { sealedMatchFor, type MatchStage } from './match-outcome.ts'
import type { PoolClient } from 'pg'
import type {
  AgentSettingsDto,
  CaptureSnapshotDto,
  SealedMatchDto,
  StartFreshEligibilityDto,
  StartFreshRefusal,
} from '@invimport/contracts'
import { START_FRESH_REFUSALS } from '@invimport/contracts'
import { captureInTransaction } from '#/capture/capture.service.ts'
import { readBatchMediaInputResult, type MediaInputScopeResult } from '#/media/inputs.service.ts'
import { readAgentSettings } from '#/agents/settings.service.ts'
import type { ProcessingConfig } from './attempts/attempts.service.ts'
import { readProcessingMediaScopes, type ProcessingMediaAvailability } from './media.service.ts'
import { ProcessingError } from './model.ts'
import type { SessionProfileId } from './sessions/session-policy.ts'
import { prepareSessionAttempt } from './sessions/session-attempts.service.ts'
import { sealLotAlone } from './sessions/claim-input.service.ts'
import { decodeSessionInput } from './session-input.ts'
import { pinnedIdentityCurrent } from './stable-identity.service.ts'
import { matchGate } from './match/gate.service.ts'
import { readStageHolds, type StageHolds } from './field-questions.service.ts'
import { effectiveMatch, restartIdentity } from './match/modes.service.ts'
import { sameBinding } from './match/state.service.ts'
import { selectJobsHoldingSlots } from './attempts/attempts.repository.ts'
import { selectCurrentJobs } from './inputs.repository.ts'
import { CurrentJob } from './model.ts'

/** Session states an explicit Start fresh may replace. */
const REPLACEABLE_STATES: ReadonlySet<string> = new Set([
  'cancelled',
  'failed',
  'interrupted',
  'resume_unavailable',
  'waiting_for_login',
])

/**
 * A grouped lot's own membership decides whether it can move to another session. One its group
 * finished can once that session failed, as nothing else of the group will take the lot up again.
 */
export function replaceableSession(
  grouped: boolean,
  membership: string | null,
  session: string | null,
) {
  if (grouped) {
    return (
      membership === 'active' ||
      membership === 'cancelled' ||
      membership === 'failed' ||
      (membership === 'finished' && session === 'failed')
    )
  }
  return session !== null && REPLACEABLE_STATES.has(session)
}

const REFUSALS = new Set<string>(START_FRESH_REFUSALS)

/** The job's subject is a lot that has been retired. */
export function subjectRetired(snapshot: CaptureSnapshotDto, subjectId: string | null) {
  return subjectId !== null && snapshot.lots.some((lot) => lot.id === subjectId && lot.retired)
}

/** The jobs any of whose attempts still hold an agent slot, until their worker is reaped. */
export async function jobsHoldingSlots(client: PoolClient, jobIds: readonly string[]) {
  if (!jobIds.length) {
    return new Set<string>()
  }
  const rows = await selectJobsHoldingSlots(client, jobIds)
  return new Set(rows.rows.map((row) => row.job_id))
}

/** The identity proposals the current attempt's input pinned. */
export function pinnedProposals(input: { manifest_bytes: Buffer; manifest_digest: Buffer }) {
  return decodeSessionInput(input.manifest_bytes, input.manifest_digest).pinned_proposal_ids
}

/**
 * The Match outcome and mode the current attempt's lot input sealed, which a replacement
 * keeps, so Start fresh can't widen what the lot's stage may publish. None for the lead's.
 */
export function sealedMatch(input: { manifest_bytes: Buffer; manifest_digest: Buffer }) {
  const manifest = decodeSessionInput(input.manifest_bytes, input.manifest_digest)
  return 'match' in manifest ? manifest.match : undefined
}

async function currentJobs(client: PoolClient, jobIds: readonly string[]) {
  const rows = await selectCurrentJobs(client, jobIds)
  return rows.rows
}

/** What a read already holds, so the preflight doesn't read it again. */
export interface EligibilityContext {
  captures?: ReadonlyMap<string, CaptureSnapshotDto>
  lotMedia?: ReadonlyMap<string, ProcessingMediaAvailability>
  /** The holds the read has worked out, so a batch's fields are read once for all its jobs. */
  holds?: StageHolds
}

/** One batch's capture and the media each of its replaceable jobs would be sealed with. */
interface BatchInputs {
  snapshot: CaptureSnapshotDto
  lotMedia: (subjectId: string) => ProcessingMediaAvailability | undefined
  batchMedia: MediaInputScopeResult | undefined
}

async function batchInputs(
  client: PoolClient,
  config: ProcessingConfig,
  batchId: string,
  jobs: readonly CurrentJob[],
  context: EligibilityContext,
): Promise<BatchInputs> {
  const snapshot =
    context.captures?.get(batchId) ?? (await captureInTransaction(client, config, batchId)).snapshot
  const liveLotJobs = jobs.filter(
    (job) => job.subject_id !== null && !subjectRetired(snapshot, job.subject_id),
  )
  const unread = liveLotJobs
    .map((job) => job.subject_id!)
    .filter((subjectId) => !context.lotMedia?.has(subjectId))
  const read = unread.length
    ? await readProcessingMediaScopes(client, config, snapshot, unread)
    : new Map<string, ProcessingMediaAvailability>()

  const lotMedia = (subjectId: string) => context.lotMedia?.get(subjectId) ?? read.get(subjectId)

  const leads = jobs.some((job) => job.subject_id === null)
  const batchMedia = leads ? await readBatchMediaInputResult(client, config, batchId) : undefined
  return { snapshot, lotMedia, batchMedia }
}

function mediaOf(job: CurrentJob, inputs: BatchInputs): MediaInputScopeResult | undefined {
  if (job.subject_id === null) {
    return inputs.batchMedia
  }
  const availability = inputs.lotMedia(job.subject_id)
  if (!availability) {
    return undefined
  }
  return availability.available
    ? { kind: 'ready', inputs: availability.inputs }
    : { kind: 'blocked', code: availability.blockedCode }
}

/** A refusal, with the settings revision it used; most are decided before settings are read. */
function refused(
  reason: StartFreshRefusal,
  settingsRevision: string | null = null,
): StartFreshEligibilityDto {
  return { allowed: false, reason, settings_revision: settingsRevision }
}

/**
 * Whether Start fresh would be accepted for each job now: every refusal `replaceSession` makes
 * before its first write, in its order, read without locks or writes. Settings and media are read
 * once for the call. The command stays authoritative and checks again in its transaction.
 */
export async function startFreshEligibility(
  client: PoolClient,
  config: ProcessingConfig,
  jobIds: readonly string[],
  context: EligibilityContext = {},
): Promise<Map<string, StartFreshEligibilityDto>> {
  const eligibility = new Map<string, StartFreshEligibilityDto>()
  if (!jobIds.length) {
    return eligibility
  }
  const profileId = config.profileId
  const holds = context.holds ?? readStageHolds(client)
  const jobs = await currentJobs(client, jobIds)
  // Only a stopped session can start again; nothing more is read for the rest.
  const replaceable = jobs.filter(
    (job) =>
      (job.attempt_id === null && job.job_state === 'failed') ||
      replaceableSession(job.grouped, job.membership_state, job.session_state),
  )
  for (const jobId of jobIds) {
    eligibility.set(jobId, refused('session_not_replaceable'))
  }
  const held = await jobsHoldingSlots(
    client,
    replaceable.map((job) => job.id),
  )
  let settings: AgentSettingsDto | undefined
  const batchIds = [...new Set(replaceable.map((job) => job.batch_id))]
  for (const batchId of batchIds) {
    const batchJobs = replaceable.filter((job) => job.batch_id === batchId)
    const inputs = await batchInputs(client, config, batchId, batchJobs, context)

    // Settings are read only when a job gets as far as sealing, as replacement reads them.
    const readSettings = async () => {
      if (profileId !== 'synthetic-session/1' && settings === undefined) {
        settings = await readAgentSettings(client, config, false)
      }
      return settings
    }

    for (const job of batchJobs) {
      const result = await jobEligibility(
        client,
        config,
        profileId,
        job,
        inputs,
        held,
        readSettings,
        holds,
      )
      eligibility.set(job.id, result)
    }
  }
  return eligibility
}

/** Why a lot with no sealed input can't restart yet, if it can't. */
export async function preclaimRestartRefusal(
  client: PoolClient,
  lotId: string,
  stage: MatchStage,
  holds?: StageHolds,
): Promise<StartFreshRefusal | undefined> {
  const gate = await matchGate(client, lotId, stage, undefined, undefined, holds)
  if (!gate.allowed || !gate.outcome || !gate.binding) {
    return 'match_waiting'
  }
  const { pins } = await restartIdentity(client, lotId, [])
  if (!(await pinnedIdentityCurrent(client, pins))) {
    return 'identity_waiting'
  }
}

/**
 * The match a stopped lot stage starts again with: the mode it worked in while its outcome stands,
 * else the lot's outcome now, as when it stopped before reading the item that gave it. None while
 * Match holds the stage, or for work sealed without an outcome, which goes through Match first.
 */
export async function restartMatch(
  client: PoolClient,
  lotId: string,
  stage: MatchStage,
  effective: SealedMatchDto | undefined,
  holds?: StageHolds,
): Promise<SealedMatchDto | undefined> {
  const gate = await matchGate(client, lotId, stage, undefined, undefined, holds)
  if (!effective?.outcome || !gate.allowed || !gate.outcome || !gate.binding) {
    return undefined
  }
  return effective.outcome.revision === gate.outcome.outcome.revision &&
    sameBinding(effective.binding, gate.binding)
    ? effective
    : sealedMatchFor(gate.outcome.outcome, stage, gate.binding)
}

async function jobEligibility(
  client: PoolClient,
  config: ProcessingConfig,
  profileId: SessionProfileId,
  job: CurrentJob,
  inputs: BatchInputs,
  held: ReadonlySet<string>,
  readSettings: () => Promise<AgentSettingsDto | undefined>,
  holds: StageHolds,
): Promise<StartFreshEligibilityDto> {
  if (inputs.snapshot.archived) {
    return refused('batch_archived')
  }
  if (subjectRetired(inputs.snapshot, job.subject_id)) {
    return refused('subject_retired')
  }
  const media = mediaOf(job, inputs)
  if (!media) {
    return refused('media_not_ready')
  }
  if (media.kind === 'blocked') {
    return refused(media.code)
  }
  if (held.has(job.id)) {
    return refused('session_reap_pending')
  }
  let pinned: readonly string[]
  let match: SealedMatchDto | undefined
  if (job.attempt_id === null || !job.manifest_bytes || !job.manifest_digest) {
    if (
      job.attempt_id !== null ||
      job.job_state !== 'failed' ||
      !job.subject_id ||
      (job.stage !== 'research' && job.stage !== 'images')
    ) {
      return refused('session_not_replaceable')
    }
    const reason = await preclaimRestartRefusal(client, job.subject_id, job.stage, holds)
    if (reason) {
      return refused(reason)
    }
    pinned = (await restartIdentity(client, job.subject_id, [])).pins
    match = job.retry_match ?? undefined
  } else {
    const input = { manifest_bytes: job.manifest_bytes, manifest_digest: job.manifest_digest }
    // The mode the attempt works in now: one a `match` item gave it replaces the sealed one.
    match = await effectiveMatch(
      client,
      job.attempt_id,
      sealedMatch(input),
      job.subject_id ?? undefined,
    )
    // The lot's identity now, with the amendments merged since, as replacement seals it.
    const restart = await restartIdentity(client, job.subject_id, pinnedProposals(input))
    pinned = restart.pins
    if (!(await pinnedIdentityCurrent(client, pinned))) {
      return refused('identity_waiting')
    }
    if (job.subject_id !== null && (job.stage === 'research' || job.stage === 'images')) {
      match = await restartMatch(client, job.subject_id, job.stage, match, holds)
      if (!match) {
        return refused('match_waiting')
      }
      if (restart.identityRevision) {
        match = { ...match, identity_revision: restart.identityRevision }
      }
    }
  }
  const settings = await readSettings()
  const settingsRevision = settings?.revision ?? null
  try {
    // Only sealing tells whether the input fits. `readTransaction` asks for the facts the jobs'
    // briefs share once.
    const { id, subject_id, stage } = job
    const sealing = {
      manifest: media.inputs.bytes.toString('utf8'),
      manifestDigest: media.inputs.digest.toString('hex'),
    }
    if (subject_id !== null && (stage === 'research' || stage === 'images')) {
      await sealLotAlone(
        client,
        config,
        profileId,
        inputs.snapshot,
        { jobId: id, lotId: subject_id, stage, retained: match },
        sealing,
        { settings, lockSettings: false, holds },
      )
    } else {
      await prepareSessionAttempt(
        client,
        config,
        profileId,
        inputs.snapshot,
        { id, subject_id, stage },
        sealing,
        { settings, lockSettings: false, pinnedProposalIds: pinned, superseding: true, match },
      )
    }
  } catch (error) {
    if (error instanceof ProcessingError && REFUSALS.has(error.code)) {
      return refused(error.code as StartFreshRefusal, settingsRevision)
    }
    throw error
  }
  return { allowed: true, settings_revision: settingsRevision }
}
