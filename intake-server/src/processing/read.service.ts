import type { PoolClient } from 'pg'
import { sessionStatesOf } from '#/agents/reads.service.ts'
import { canonicalRecord } from '@invimport/contracts/json'
import {
  JOB_OUTPUTS_MAX,
  validate,
  type CaptureSnapshotDto,
  type CategoryCheckDto,
  type ProcessingInputV7Dto,
  type ProcessingJobDto,
  type SessionContinuationDto,
  type StageProposalDto,
  type StartFreshEligibilityDto,
  type ProcessingQuestionDto,
  type ProcessingQuestionV2Dto,
  type ProcessingQuestionFigureDto,
  type QuestionFigureDto,
  type ProcessingSnapshotDto,
  type ProcessingStateDto,
  type ProcessingActivityDto,
} from '@invimport/contracts'
import { viewSizes } from '@invimport/contracts/media'
import { captureInTransaction } from '#/capture/capture.service.ts'
import type { ProcessingConfig } from './attempts/attempts.service.ts'
import { readProcessingMediaScopes, type ProcessingMediaAvailability } from './media.service.ts'
import { fail, failDamaged, unseal, waitingInputBlocker } from './model.ts'
import {
  MAX_JOB_RESULTS,
  MAX_JOBS_PER_BATCH,
  MAX_PROCESSING_SNAPSHOT_BYTES,
  MIN_CHANNEL_SECRET_BYTES,
  MAX_ACTIVITY_BATCHES,
} from './limits.ts'
import {
  isSessionMessage,
  retainedSessionProposal,
  retainedSessionQuestion,
  type BatchMediaVersion,
  type RetainedQuestionSeal,
} from './retained.service.ts'
import { decodeSessionInput } from './session-input.ts'
import { hostAgentProfile, vmAgentProfile } from './sessions/session-policy.ts'
import { batchVersionBlobs } from '#/media/reads.service.ts'
import { readContinuations, viewKey } from '#/agents/session/continuation.service.ts'
import { startFreshEligibility } from './start-fresh-eligibility.service.ts'
import { jobsTakingMessages } from '#/agents/tools/inbox.service.ts'
import { latestStatuses } from '#/agents/tools/outbox.service.ts'
import { canCancelProcessingAttempt } from './state.service.ts'
import { readStageHolds } from './field-questions.service.ts'
import { activeSubjectJobs, countSteps, retiredLotIds } from './steps.ts'
import { pausedAmong } from '#/agents/pause.service.ts'
import { unreadableBatches, type UnreadableBatches } from './unreadable-batches.ts'
import { answeredQuestionFacts } from './questions/answered-questions.service.ts'
import { budgetAnswers } from './questions/answer-summary.ts'
import {
  questionFigureStatesForQuestions,
  type FigureStates,
} from './questions/question-figures.service.ts'
import {
  outputKinds,
  shownOutputs,
  type PublishedOutput,
  type ShownOutput,
} from './counting-outputs.ts'
import { heldAmendments } from './match/reads.service.ts'
import { onBrokenBasis } from './identity-basis.service.ts'
import {
  currentJobState,
  endedJobs,
  inputCurrency,
  otherVersionAttempts,
  jobMedia,
  jobParked,
  lotSubjects,
  selectedJobs,
  staleOpenQuestion,
  unclaimedJobs,
  type InputCurrency,
  type SelectedJob,
} from './jobs/job-state.service.ts'
import {
  selectProposalsMovedOnMatch,
  selectActiveBatchIds,
  selectProposalCurrentnessFacts,
  selectProposalsByJob,
  selectQuestionsByJob,
} from './attempts/attempts.repository.ts'
import { selectInputManifests } from './inputs.repository.ts'
import { selectAnyBatchJob } from './jobs/jobs.repository.ts'
import { selectEarlierSessionCounts } from './attempts/attempt-lots.repository.ts'
import { selectAttemptOpenCounts } from './questions/questions.repository.ts'
import { Currentness, ProposalCurrentnessFacts } from './model.ts'
import { keptFields, type KeptColumns } from './kept-outputs.service.ts'

const JOB_BATCH_CHUNK_SIZE = 50

type RetainedProposalRow = {
  id: string
  attemptId: string
  inputId: string
  messageId: string
  valueBytes: Buffer
  valueDigest: Buffer
  categoryCheck: CategoryCheckDto | null
  tagChecks: CategoryCheckDto[] | null
  jobId: string
  commandId: string
  manifestDigest: Buffer
  envelopeBytes: Buffer
  envelopeDigest: Buffer
  disposition: string
  kept: KeptColumns
}

type RetainedQuestionRow = {
  id: string
  batchId: string
  jobId: string
  attemptId: string
  messageId: string
  inputId: string
  revision: string
  state: ProcessingQuestionDto['state']
  specBytes: Buffer
  specDigest: Buffer
  askedAt: Date | null
  blocksApproval: boolean
  identityRevision: string | null
  commandId: string
  manifestDigest: Buffer
  envelopeBytes: Buffer
  envelopeDigest: Buffer
  disposition: string
}

/** A published output with what it is about and why it is stale, as `shownOutputs` chose it. */
type ShownProposal = ShownOutput<PublishedOutput & { row: RetainedProposalRow }>

/** Each job's outputs that it shows, newest first (`shownOutputs`). */
async function shownProposals(
  client: PoolClient,
  capture: CaptureSnapshotDto,
  jobs: readonly { id: string; attemptId: string | null }[],
  currentness: ReadonlyMap<string, Currentness>,
): Promise<Map<string, ShownProposal[]>> {
  const shown = new Map<string, ShownProposal[]>()
  if (!jobs.length) {
    return shown
  }
  const retired = retiredLotIds(capture)
  const held = await heldAmendments(client, capture.id)
  const published = await proposalsByJob(
    client,
    jobs.map((job) => job.id),
  )
  for (const job of jobs) {
    const outputs = (published.get(job.id) ?? []).map((row) => {
      const retained = unseal(row.valueBytes, row.valueDigest)
      validate('StageProposal', retained)
      const value = retained as StageProposalDto
      return {
        id: row.id,
        attemptId: row.attemptId,
        subjectId: value.subject_id,
        kinds: outputKinds(value),
        row,
      }
    })
    const chosen = shownOutputs(outputs, {
      currentAttemptId: job.attemptId,
      staleReason: (id) => {
        const known = currentness.get(id)
        return known?.state === 'stale' ? known.reason : null
      },
      amendmentHeld: (id) => held.has(id),
      retired: (subjectId) => retired.has(subjectId),
    })
    if (chosen.length > JOB_OUTPUTS_MAX) {
      fail('processing_capacity')
    }
    shown.set(job.id, chosen)
  }
  return shown
}

async function proposalsByJob(
  client: PoolClient,
  jobIds: readonly string[],
): Promise<Map<string, RetainedProposalRow[]>> {
  const grouped = new Map<string, RetainedProposalRow[]>()
  for (let start = 0; start < jobIds.length; start += JOB_BATCH_CHUNK_SIZE) {
    const chunk = jobIds.slice(start, start + JOB_BATCH_CHUNK_SIZE)
    const rows = await selectProposalsByJob(client, chunk)
    for (const row of rows.rows) {
      const list = grouped.get(row.job_id) ?? []
      list.push({
        id: row.id,
        attemptId: row.attempt_id,
        inputId: row.input_id,
        messageId: row.message_id,
        valueBytes: row.value_bytes,
        valueDigest: row.value_digest,
        categoryCheck: row.category_check,
        tagChecks: row.tag_checks,
        jobId: row.job_id,
        commandId: row.command_id,
        manifestDigest: row.manifest_digest,
        envelopeBytes: row.envelope_bytes,
        envelopeDigest: row.envelope_digest,
        disposition: row.disposition,
        kept: row,
      })
      grouped.set(row.job_id, list)
    }
  }
  return grouped
}

/** The input each shown output's session was given, which its citations are checked against. */
async function outputManifests(client: PoolClient, shown: Iterable<readonly ShownProposal[]>) {
  const ids = new Set([...shown].flat().map(({ row }) => row.inputId))
  if (!ids.size) {
    return new Map<string, ProcessingInputV7Dto>()
  }
  const rows = await selectInputManifests(client, [...ids])
  return new Map(
    rows.rows.map((row) => [row.id, decodeSessionInput(row.manifest_bytes, row.manifest_digest)]),
  )
}

async function questionsByJob(
  client: PoolClient,
  jobIds: readonly string[],
): Promise<Map<string, RetainedQuestionRow[]>> {
  const grouped = new Map<string, RetainedQuestionRow[]>()
  if (!jobIds.length) {
    return grouped
  }
  const perJobCap = MAX_JOB_RESULTS + 1
  for (let start = 0; start < jobIds.length; start += JOB_BATCH_CHUNK_SIZE) {
    const chunk = jobIds.slice(start, start + JOB_BATCH_CHUNK_SIZE)
    const rows = await selectQuestionsByJob(client, chunk, perJobCap)
    for (const row of rows.rows) {
      const list = grouped.get(row.job_id) ?? []
      list.push({
        id: row.id,
        batchId: row.batch_id,
        jobId: row.job_id,
        attemptId: row.attempt_id,
        messageId: row.message_id,
        inputId: row.input_id,
        revision: row.revision,
        state: row.state,
        specBytes: row.spec_bytes,
        specDigest: row.spec_digest,
        askedAt: row.asked_at,
        blocksApproval: row.blocks_approval,
        identityRevision: row.identity_revision,
        commandId: row.command_id,
        manifestDigest: row.manifest_digest,
        envelopeBytes: row.envelope_bytes,
        envelopeDigest: row.envelope_digest,
        disposition: row.disposition,
      })
      grouped.set(row.job_id, list)
    }
  }
  return grouped
}

async function projectProposalsForJob(
  job: { subjectId: string | null },
  proposals: readonly ShownProposal[],
  manifests: ReadonlyMap<string, ProcessingInputV7Dto>,
  currentness: ReadonlyMap<string, Currentness>,
  batchLots: ReadonlySet<string>,
  loadBatchVersions: (batchId: string) => Promise<readonly BatchMediaVersion[]>,
): Promise<ProcessingJobDto['proposals']> {
  const projected: ProcessingJobDto['proposals'] = []
  for (const { row, stale } of proposals) {
    const manifest = manifests.get(row.inputId)
    if (!manifest || !isSessionMessage(row)) {
      return failDamaged('retained_proposal_binding_invalid')
    }
    // The propose tool checked delivery; a citation still names a real version of this batch.
    const batchVersions = await loadBatchVersions(manifest.batch_id)
    const value = retainedSessionProposal(row, job.subjectId, manifest, batchLots, batchVersions)
    const state = stale ? { state: 'stale' as const, reason: stale } : currentness.get(row.id)
    projected.push({
      id: row.id,
      message_id: row.messageId,
      value,
      ...(row.categoryCheck ? { category_check: row.categoryCheck } : {}),
      ...(row.tagChecks ? { tag_checks: row.tagChecks } : {}),
      ...(state ? { currentness: state } : {}),
      ...keptFields(row.kept),
    })
  }
  return projected
}

function projectQuestionsForJob(
  job: { attemptId: string | null; subjectId: string | null },
  questions: readonly RetainedQuestionRow[],
  currentState: ProcessingStateDto,
  batchSubjects: ReadonlySet<string>,
  figureStates: FigureStates,
): ProcessingJobDto['questions'] {
  if (questions.length > MAX_JOB_RESULTS) {
    fail('processing_capacity')
  }
  return questions.map((question) => {
    const stale = staleOpenQuestion(question, { state: currentState, attemptId: job.attemptId })
    const blocks = question.blocksApproval && question.state === 'open' && !stale
    return {
      id: question.id,
      job_id: question.jobId,
      attempt_id: question.attemptId,
      input_sha256: question.manifestDigest.toString('hex'),
      revision: question.revision.toString(),
      state: stale ? 'superseded' : question.state,
      ...questionContent(question, job.subjectId, batchSubjects, figureStates),
      ...(question.askedAt ? { asked_at: question.askedAt.toISOString() } : {}),
      ...(blocks ? { blocks_approval: true as const } : {}),
      ...(question.identityRevision ? { identity_revision: question.identityRevision } : {}),
    }
  })
}

/** Caller owns the same repeatable-read transaction as capture authorization and stream cursor. */
/**
 * How many sessions before its current attempt each job took part in, by the session history's
 * rule: an attempt that held the job, its own or a lot group's, with a session state.
 */
async function earlierSessions(
  client: PoolClient,
  jobs: readonly { id: string; attemptId: string }[],
): Promise<Map<string, number>> {
  if (!jobs.length) {
    return new Map()
  }
  const result = await selectEarlierSessionCounts(
    client,
    jobs.map((job) => job.id),
    jobs.map((job) => job.attemptId),
  )
  return new Map(result.rows.map((row) => [row.job_id, Number(row.earlier)]))
}

/** Why the claim leaves a waiting lot out for its own inputs, by the check the claim makes. */
function waitingBlocker(
  capture: CaptureSnapshotDto,
  media: ReadonlyMap<string, ProcessingMediaAvailability>,
  job: { subjectId: string | null },
) {
  const own = job.subjectId === null ? undefined : media.get(job.subjectId)
  if (!own?.available) {
    if (own?.partAttachment) {
      return 'unsupported_processing_input' as const
    }
    // The claim fails it for this, but only once a session has a free slot.
    return own?.blockedCode === 'media_input_capacity' ? own.blockedCode : undefined
  }
  return waitingInputBlocker(capture, job.subjectId!, {
    manifest: own.inputs.bytes.toString('utf8'),
    sha256: own.inputs.digest.toString('hex'),
  })
}

export async function processingSnapshot(
  client: PoolClient,
  config: ProcessingConfig,
  capture: CaptureSnapshotDto,
  /**
   * The batch's own read says whether Start fresh would be accepted; summaries skip it. Without
   * `sessions`, no session table is read: jobs carry no session state, status line or questions
   * (whose answers come from the session inbox). Without `continuations`, no job says how its
   * session goes on, which runs the runner's checks for each session.
   */
  {
    startFresh = false,
    sessions = true,
    continuations: withContinuations = true,
  }: { startFresh?: boolean; sessions?: boolean; continuations?: boolean } = {},
): Promise<ProcessingSnapshotDto> {
  const retainedJobs = await selectedJobs(client, capture.id)
  const waiting = await unclaimedJobs(client, capture.id)
  const retired = retiredLotIds(capture)
  const ended = (await endedJobs(client, capture)).filter((job) => !retired.has(job.subjectId))
  const unattached = [...waiting, ...ended]
  const media = await readProcessingMediaScopes(
    client,
    config,
    capture,
    lotSubjects([...retainedJobs, ...waiting]),
  )
  const batchLots = new Set(capture.lots.map((lot) => lot.id))
  const batchSubjects = new Set([...batchLots, ...capture.parts.map((part) => part.id)])
  const sessionStates = new Map(
    sessions && retainedJobs.length
      ? (
          await sessionStatesOf(
            client,
            retainedJobs.map((job) => job.attemptId),
          )
        ).map((row) => [row.attemptId, row.state])
      : [],
  )
  const currentness = await proposalCurrentness(client, capture.id)
  const statuses = await latestStatuses(client, [...sessionStates.keys()])
  const earlier = sessions ? await earlierSessions(client, retainedJobs) : new Map<string, number>()
  const sessionJobIds = retainedJobs
    .filter((job) => sessionStates.get(job.attemptId))
    .map((job) => job.id)
  const chatEligible = await jobsTakingMessages(client, sessionJobIds, capture.archived)
  // Start fresh and the continuations ask the same of the same lots.
  const holds = readStageHolds(client)
  const eligibility = startFresh
    ? await startFreshEligibility(client, config, sessionJobIds, {
        captures: new Map([[capture.id, capture]]),
        lotMedia: media,
        holds,
      })
    : new Map<string, StartFreshEligibilityDto>()

  const continuations = withContinuations
    ? await readContinuations(
        client,
        config,
        retainedJobs
          .filter((job) => sessionStates.get(job.attemptId))
          .map((job) => ({ attemptId: job.attemptId, jobId: job.id })),
        eligibility,
        holds,
      )
    : new Map<string, SessionContinuationDto>()

  const shown = await shownProposals(
    client,
    capture,
    [...retainedJobs, ...unattached.map((job) => ({ id: job.id, attemptId: null }))],
    currentness,
  )
  const manifests = await outputManifests(client, shown.values())
  // A lot with no attempt keeps the questions its earlier sessions asked, for their Answered folds.
  const groupedQuestions = sessions
    ? await questionsByJob(
        client,
        [...retainedJobs, ...unattached].map((job) => job.id),
      )
    : new Map<string, RetainedQuestionRow[]>()
  const allQuestionIds: string[] = []
  for (const job of [...retainedJobs, ...unattached]) {
    const jobQuestions = groupedQuestions.get(job.id)
    if (!jobQuestions) {
      continue
    }
    if (jobQuestions.length > MAX_JOB_RESULTS) {
      fail('processing_capacity')
    }
    for (const question of jobQuestions) {
      allQuestionIds.push(question.id)
    }
  }
  const figureStates = await questionFigureStatesForQuestions(client, allQuestionIds)
  const versionsByBatch = new Map<string, Promise<readonly BatchMediaVersion[]>>()

  const loadBatchVersions = (batchId: string): Promise<readonly BatchMediaVersion[]> => {
    let existing = versionsByBatch.get(batchId)
    if (!existing) {
      existing = batchVersionBlobs(client, batchId).then((rows) =>
        rows.map(({ blobDigest, ...version }) => ({
          ...version,
          digest: blobDigest.toString('hex'),
        })),
      )
      versionsByBatch.set(batchId, existing)
    }
    return existing
  }

  const outputsOf = (job: { id: string; subjectId: string | null }) =>
    projectProposalsForJob(
      job,
      shown.get(job.id) ?? [],
      manifests,
      currentness,
      batchLots,
      loadBatchVersions,
    )

  const jobs: ProcessingJobDto[] = []
  const otherVersion = sessions
    ? await otherVersionAttempts(client, retainedJobs)
    : new Set<string>()
  for (const job of retainedJobs) {
    const sessionState = sessionStates.get(job.attemptId)
    const continuation = continuations.get(viewKey({ attemptId: job.attemptId, jobId: job.id }))
    const latestStatus = statuses.get(job.attemptId)
    const currency = inputCurrency(config, job, capture, jobMedia(media, job), otherVersion)
    const state = currentJobState(job, currency)
    const proposals = await outputsOf(job)
    const questions = projectQuestionsForJob(
      job,
      groupedQuestions.get(job.id) ?? [],
      state,
      batchSubjects,
      figureStates,
    )
    jobs.push({
      id: job.id,
      subject_id: job.subjectId,
      stage: job.stage,
      revision: job.revision.toString(),
      state,
      attempt_id: job.attemptId,
      input_sha256: job.inputDigest.toString('hex'),
      attempt_number: job.attemptNumber.toString(),
      qualification: jobManifestQualification(job.inputBytes, job.inputDigest),
      can_cancel: await canCancelProcessingAttempt(
        client,
        { id: job.id, current_attempt_id: job.currentAttemptId, state: job.state },
        { id: job.attemptId, state: job.attemptState },
        capture.archived,
      ),
      ...(currency.blockedCode ? { blocked_code: currency.blockedCode } : {}),
      ...(jobParked({ state, attemptState: job.attemptState }) ? { parked: true as const } : {}),
      ...(sessionState
        ? {
            session_state: sessionState,
            // The job as stored: one whose media is unavailable reads superseded but takes chat.
            chat_eligible: chatEligible.has(job.id) && job.attemptId === job.currentAttemptId,
          }
        : {}),
      ...(continuation ? { continuation } : {}),
      ...(latestStatus ? { latest_status: latestStatus } : {}),
      ...(sessionState ? { earlier_sessions: earlier.get(job.id) ?? 0 } : {}),
      ...(eligibility.has(job.id) ? { start_fresh: eligibility.get(job.id)! } : {}),
      proposals,
      questions,
    })
  }

  const detached = async (
    job: Pick<SelectedJob, 'id' | 'subjectId' | 'stage' | 'revision'>,
    state: ProcessingStateDto,
  ) => ({
    id: job.id,
    subject_id: job.subjectId,
    stage: job.stage,
    revision: job.revision.toString(),
    state,
    can_cancel: false,
    proposals: await outputsOf(job),
    questions: projectQuestionsForJob(
      { attemptId: null, subjectId: job.subjectId },
      groupedQuestions.get(job.id) ?? [],
      state,
      batchSubjects,
      figureStates,
    ),
  })

  for (const job of waiting) {
    const blocker = waitingBlocker(capture, media, job)
    jobs.push({
      ...(await detached(job, 'unclaimed')),
      // Cancel takes an unclaimed lot by its job and revision.
      can_cancel: !capture.archived,
      ...(blocker ? { blocked_code: blocker } : {}),
    })
  }
  for (const job of ended) {
    jobs.push({
      ...(await detached(job, job.state)),
      // Only the claim fails a waiting lot, for inputs over what one session takes.
      ...(job.state === 'failed' ? { blocked_code: 'media_input_capacity' as const } : {}),
    })
  }
  const configured = Buffer.byteLength(config.channelSecret) >= MIN_CHANNEL_SECRET_BYTES
  const snapshot: ProcessingSnapshotDto = {
    runner_status: configuredRunnerStatus(configured, config),
    batch_id: capture.id,
    capture_revision: capture.revision,
    archived: capture.archived,
    jobs,
    cursor: capture.cursor,
    ...((await pausedAmong(client, [capture.id])).size ? { paused: true as const } : {}),
  }
  // Answer members are budgeted into the room the snapshot leaves without them, newest first.
  const answers = sessions ? await answeredQuestionFacts(client, config, capture.id, jobs) : []
  const withoutAnswers = Buffer.byteLength(canonicalRecord(snapshot))
  if (withoutAnswers > MAX_PROCESSING_SNAPSHOT_BYTES) {
    fail('processing_capacity')
  }
  budgetAnswers(answers, MAX_PROCESSING_SNAPSHOT_BYTES - withoutAnswers)
  validate('ProcessingSnapshot', snapshot)
  if (Buffer.byteLength(canonicalRecord(snapshot)) > MAX_PROCESSING_SNAPSHOT_BYTES) {
    fail('processing_capacity')
  }
  return snapshot
}

const activeStates = new Set<ProcessingStateDto>([
  'queued',
  'running',
  'waiting_for_user',
  'waiting_for_login',
  'waiting_for_capacity',
  'interrupted',
])

function activityJob(
  job: SelectedJob,
  currency: InputCurrency,
): ProcessingActivityDto['jobs'][number] {
  const state = currentJobState(job, currency)
  return {
    batch_id: job.batchId,
    job_id: job.id,
    attempt_id: job.attemptId,
    state,
    input_current: currency.current,
    ...(currency.blockedCode ? { blocked_code: currency.blockedCode } : {}),
    ...(jobParked({ state, attemptState: job.attemptState }) ? { parked: true as const } : {}),
  }
}

async function activeJobs(client: PoolClient, config: ProcessingConfig, batchId: string) {
  const { snapshot } = await captureInTransaction(client, config, batchId)
  const retainedJobs = await selectedJobs(client, batchId)
  const media = await readProcessingMediaScopes(client, config, snapshot, lotSubjects(retainedJobs))
  const otherVersion = await otherVersionAttempts(client, retainedJobs)
  return retainedJobs.flatMap((job) => {
    const currency = inputCurrency(config, job, snapshot, jobMedia(media, job), otherVersion)
    return activeStates.has(currentJobState(job, currency)) ? [activityJob(job, currency)] : []
  })
}

/**
 * The account's jobs under way, across its batches. A held slot is a session's fact, not a job's.
 * `truncated` also says when a batch's records couldn't be read, so its jobs are missing.
 */
export async function processingActivity(
  client: PoolClient,
  config: ProcessingConfig,
  unreadable: UnreadableBatches = unreadableBatches(),
): Promise<ProcessingActivityDto> {
  const jobs: ProcessingActivityDto['jobs'] = []

  const batches = await selectActiveBatchIds(
    client,
    activeStates,
    config.actorId,
    config.targetId,
    config.targetContextId,
    MAX_ACTIVITY_BATCHES + 1,
  )
  let truncated = batches.length > MAX_ACTIVITY_BATCHES

  for (const batch of batches.slice(0, MAX_ACTIVITY_BATCHES)) {
    const active = await unreadable.readable(batch.batchId, 'jobs', () =>
      activeJobs(client, config, batch.batchId),
    )
    if (!active) {
      truncated = true
      continue
    }
    jobs.push(...active)
    if (jobs.length > MAX_JOBS_PER_BATCH) {
      truncated = true
      break
    }
  }

  const activity = {
    jobs: jobs.slice(0, MAX_JOBS_PER_BATCH),
    truncated,
  }
  validate('ProcessingActivity', activity)
  return activity
}

export interface ProcessingSummaryJob {
  id: string
  subject_id: string | null
  stage: ProcessingJobDto['stage']
  state: ProcessingStateDto
  attempt_id: string
  blocked_code?: ProcessingJobDto['blocked_code']
  parked?: true
  /** An interrupted job's session state, which says whether it can resume. */
  session_state?: ProcessingJobDto['session_state']
  open_questions: number
}

export interface ProcessingSummary {
  paused: boolean
  jobs: ProcessingSummaryJob[]
}

/**
 * Bounded summary reader for inbox and masthead counts inside the caller's repeatable-read
 * transaction. Preserves exact currentness, supersession, paused and open-question rules
 * without reading proposal bodies, answer history or question figures.
 */
export async function processingSummary(
  client: PoolClient,
  config: ProcessingConfig,
  capture: CaptureSnapshotDto,
): Promise<ProcessingSummary> {
  const retainedJobs = await selectedJobs(client, capture.id)
  const paused = (await pausedAmong(client, [capture.id])).size > 0
  if (!retainedJobs.length) {
    return { paused, jobs: [] }
  }
  const media = await readProcessingMediaScopes(client, config, capture, lotSubjects(retainedJobs))
  const evaluated: Array<{
    job: SelectedJob
    state: ProcessingStateDto
    blockedCode?: ProcessingJobDto['blocked_code']
  }> = []
  const currentAttemptIds: string[] = []
  const otherVersion = await otherVersionAttempts(client, retainedJobs)
  for (const job of retainedJobs) {
    const currency = inputCurrency(config, job, capture, jobMedia(media, job), otherVersion)
    const state = currentJobState(job, currency)
    evaluated.push({ job, state, blockedCode: currency.blockedCode })
    if (state !== 'superseded') {
      currentAttemptIds.push(job.attemptId)
    }
  }
  const openCountByJob = new Map<string, number>()
  if (currentAttemptIds.length) {
    for (let start = 0; start < currentAttemptIds.length; start += JOB_BATCH_CHUNK_SIZE) {
      const chunk = currentAttemptIds.slice(start, start + JOB_BATCH_CHUNK_SIZE)
      const rows = await selectAttemptOpenCounts(client, capture.id, chunk)
      for (const row of rows.rows) {
        openCountByJob.set(row.job_id, row.open_count)
      }
    }
  }
  const interrupted = evaluated.filter(({ state }) => state === 'interrupted')
  const interruptedSessions = new Map(
    interrupted.length
      ? (
          await sessionStatesOf(
            client,
            interrupted.map(({ job }) => job.attemptId),
          )
        ).map((row) => [row.attemptId, row.state])
      : [],
  )
  return {
    paused,
    jobs: evaluated.map(({ job, state, blockedCode }) => ({
      id: job.id,
      subject_id: job.subjectId,
      stage: job.stage,
      state,
      attempt_id: job.attemptId,
      ...(blockedCode ? { blocked_code: blockedCode } : {}),
      ...(jobParked({ state, attemptState: job.attemptState }) ? { parked: true as const } : {}),
      ...(interruptedSessions.get(job.attemptId)
        ? { session_state: interruptedSessions.get(job.attemptId)! }
        : {}),
      // The counts are by attempt, and a group's other lots may still be current.
      open_questions: state === 'superseded' ? 0 : (openCountByJob.get(job.id) ?? 0),
    })),
  }
}

/**
 * Inbox observations reuse the destination's exact currentness and supersession policy. The
 * questions are the agents' own; `appQuestionCount` counts Match's and the fields'.
 */
export async function inboxProcessing(
  client: PoolClient,
  config: ProcessingConfig,
  capture: CaptureSnapshotDto,
) {
  const retained = await selectAnyBatchJob(client, capture.id)
  if (!retained.length) {
    return { open_questions: 0, active_jobs: 0 }
  }
  const summary = await processingSummary(client, config, capture)
  // TODO(#1715): lots with no attempt, waiting or ended, aren't counted here as the header does.
  const jobs = activeSubjectJobs(summary.jobs, retiredLotIds(capture))
  return {
    open_questions: jobs.reduce((sum, job) => sum + job.open_questions, 0),
    active_jobs: jobs.filter((job) => job.state === 'running' || job.state === 'queued').length,
    steps: countSteps(jobs),
  }
}

function jobManifestQualification(
  bytes: Buffer,
  digest: Buffer,
): ProcessingJobDto['qualification'] {
  const profileId = decodeSessionInput(bytes, digest).profile_id
  return hostAgentProfile(profileId) || vmAgentProfile(profileId)
    ? 'native_unverified'
    : 'fixture_only'
}

type QuestionContent = Pick<
  ProcessingQuestionV2Dto,
  'subject_id' | 'schema_version' | 'fields' | 'title' | 'reason' | 'steps' | 'figures'
>

/** Each question's content once: its subject, the fields it affects and its steps. */
function questionContent(
  question: RetainedQuestionSeal & { id: string },
  subjectId: string | null,
  batchSubjects: ReadonlySet<string>,
  figureStates: FigureStates,
): QuestionContent {
  if (!isSessionMessage(question)) {
    return failDamaged('retained_question_binding_invalid')
  }
  const ask = retainedSessionQuestion(question, subjectId, batchSubjects)
  // Only the lead session may ask about the whole batch.
  const askedSubject =
    ask.subject_id ?? (subjectId === null ? null : failDamaged('retained_question_binding_invalid'))
  return {
    subject_id: askedSubject,
    schema_version: ask.schema_version,
    fields: ask.fields,
    ...(ask.title ? { title: ask.title } : {}),
    reason: ask.reason,
    steps: ask.steps,
    ...(ask.figures ? { figures: shownFigures(question.id, ask.figures, figureStates) } : {}),
  }
}

/** A question's figures with each one's render state and the page it shows. */
function shownFigures(
  questionId: string,
  figures: QuestionFigureDto[],
  states: FigureStates,
): ProcessingQuestionFigureDto[] {
  return figures.map((figure, index) => {
    const state = states.get(questionId)?.get(index + 1)
    if (!state) {
      failDamaged('retained_question_figure_missing')
    }
    return { ...figure, ...state!, sizes: viewSizes({ ...state!, view: figure.view }) }
  })
}

function configuredRunnerStatus(
  configured: boolean,
  config: ProcessingConfig,
): ProcessingSnapshotDto['runner_status'] {
  if (!configured) {
    return 'unconfigured'
  }
  return hostAgentProfile(config.profileId) || vmAgentProfile(config.profileId)
    ? 'native_unverified'
    : 'fixture_only'
}

/**
 * Each session proposal's currentness facts, in one bounded query per batch, for every proposal
 * or only the named ones: stale when a relied-on source changed, provisional while an open
 * question of a current attempt shares one of its fields and its subject.
 */
export async function proposalCurrentnessFacts(
  client: PoolClient,
  batchId: string,
  proposalIds?: readonly string[],
) {
  const rows = await selectProposalCurrentnessFacts(
    client,
    batchId,
    proposalIds ? [...proposalIds] : null,
  )
  // An identity whose basis no longer holds reads as stale, whether or not a stale row says so.
  const broken = await onBrokenBasis(client, { batchId, proposalIds })
  // An output published under a Match outcome, identity or binding the lot has moved on from,
  // and anything relying on one, at any depth, reads as stale too.
  const moved = await movedOnMatch(client, batchId)
  return new Map<string, ProposalCurrentnessFacts>(
    rows.rows.map((row) => [
      row.id,
      {
        stale: row.stale ?? (broken.has(row.id) || moved.has(row.id) ? 'source_superseded' : null),
        provisionalQuestionIds: row.provisional_question_ids,
      },
    ]),
  )
}

/**
 * The batch's proposals published under a Match outcome, identity revision or Capture binding
 * their lot has moved on from (`processing_proposal_match`), with every proposal relying on one
 * through `proposal` sources, at any depth.
 */
export async function movedOnMatch(client: PoolClient, batchId: string) {
  const rows = await selectProposalsMovedOnMatch(client, batchId)
  return new Set(rows.rows.map((row) => row.id))
}

/** Each session proposal's currentness as the snapshot shows it; stale takes precedence. */
async function proposalCurrentness(client: PoolClient, batchId: string) {
  const facts = await proposalCurrentnessFacts(client, batchId)
  return new Map<string, Currentness>([...facts].map(([id, fact]) => [id, currentnessOf(fact)]))
}

function currentnessOf(fact: ProposalCurrentnessFacts): Currentness {
  if (fact.stale) {
    return { state: 'stale', reason: fact.stale }
  }
  return fact.provisionalQuestionIds.length ? { state: 'provisional' } : { state: 'current' }
}
