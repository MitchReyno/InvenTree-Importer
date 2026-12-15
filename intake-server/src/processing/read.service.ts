import type { PoolClient } from 'pg'
import { sessionStatesOf } from '#/agents/reads.service.ts'
import { canonicalRecord } from '@invimport/contracts/json'
import {
  validate,
  type CaptureSnapshotDto,
  type ProcessingJobDto,
  type StartFreshEligibilityDto,
  type ProcessingQuestionDto,
  type ProcessingQuestionV1Dto,
  type ProcessingQuestionV2Dto,
  type ProcessingQuestionFigureDto,
  type QuestionFigureDto,
  type ProcessingSnapshotDto,
  type ProcessingStateDto,
  type ProcessingActivityDto,
} from '@invimport/contracts'
import { captureInTransaction } from '#/capture/capture.service.ts'
import type { ProcessingConfig } from './attempts/attempts.service.ts'
import { readProcessingMediaScopes } from './media.service.ts'
import { fail } from './model.ts'
import {
  MAX_JOB_RESULTS,
  MAX_JOBS_PER_BATCH,
  MAX_PROCESSING_SNAPSHOT_BYTES,
  MIN_CHANNEL_SECRET_BYTES,
  MAX_ACTIVITY_BATCHES,
} from './limits.ts'
import {
  isSessionMessage,
  retainedQuestionSpec,
  retainedProposalValue,
  retainedSessionProposal,
  retainedSessionQuestion,
  type BatchMediaVersion,
  type RetainedQuestionSeal,
} from './retained.service.ts'
import { decodeJobInput, isSessionInput } from './session-input.ts'
import { batchVersionBlobs } from '#/media/reads.service.ts'
import { readContinuations, viewKey } from '#/agents/session/continuation.service.ts'
import { startFreshEligibility } from './start-fresh-eligibility.service.ts'
import { latestStatuses } from '#/agents/tools/outbox.service.ts'
import { verifyRetainedResearchSources } from './research-sources.service.ts'
import { canCancelProcessingAttempt } from './state.service.ts'
import { activeSubjectJobs, countSteps, retiredLotIds } from './steps.ts'
import { pausedAmong } from '#/agents/pause.service.ts'
import { batchInputVersion } from './stage-policy.service.ts'
import { answeredQuestionFacts } from './questions/answered-questions.service.ts'
import { budgetAnswers } from './questions/answer-summary.ts'
import {
  questionFigureStatesForQuestions,
  type FigureStates,
} from './questions/question-figures.service.ts'
import { onBrokenBasis } from './identity-basis.service.ts'
import {
  currentJobState,
  inputCurrency,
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
  selectOwnedAttemptJob,
  selectProposalsMovedOnMatch,
  selectActiveBatchIds,
  selectProposalCurrentnessFacts,
  selectCurrentProposalsByJob,
  selectQuestionsByJob,
} from './attempts/attempts.repository.ts'
import { selectActorLanes } from './lanes.repository.ts'
import { selectAnyBatchJob } from './jobs/jobs.repository.ts'
import { selectEarlierSessionCounts } from './attempts/attempt-lots.repository.ts'
import { selectAttemptOpenCounts } from './questions/questions.repository.ts'
import { Currentness, ProposalCurrentnessFacts } from './model.ts'

const JOB_BATCH_CHUNK_SIZE = 50

type RetainedProposalRow = {
  id: string
  attemptId: string
  messageId: string
  valueBytes: Buffer
  valueDigest: Buffer
  jobId: string
  commandId: string
  manifestDigest: Buffer
  envelopeBytes: Buffer
  envelopeDigest: Buffer
  disposition: string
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
  commandId: string
  manifestDigest: Buffer
  envelopeBytes: Buffer
  envelopeDigest: Buffer
  disposition: string
}

async function proposalsByJob(
  client: PoolClient,
  jobIds: readonly string[],
): Promise<Map<string, RetainedProposalRow[]>> {
  const grouped = new Map<string, RetainedProposalRow[]>()
  if (!jobIds.length) {
    return grouped
  }
  const perJobCap = MAX_JOB_RESULTS + 1
  for (let start = 0; start < jobIds.length; start += JOB_BATCH_CHUNK_SIZE) {
    const chunk = jobIds.slice(start, start + JOB_BATCH_CHUNK_SIZE)
    const rows = await selectCurrentProposalsByJob(client, chunk, perJobCap)
    for (const row of rows.rows) {
      const list = grouped.get(row.job_id) ?? []
      list.push({
        id: row.id,
        attemptId: row.attempt_id,
        messageId: row.message_id,
        valueBytes: row.value_bytes,
        valueDigest: row.value_digest,
        jobId: row.job_id,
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
  client: PoolClient,
  config: ProcessingConfig,
  job: SelectedJob,
  proposals: readonly RetainedProposalRow[],
  batchLots: ReadonlySet<string>,
  loadBatchVersions: (batchId: string) => Promise<readonly BatchMediaVersion[]>,
): Promise<ProcessingJobDto['proposals']> {
  const manifest = decodeJobInput(job.inputBytes, job.inputDigest)
  if (proposals.length > MAX_JOB_RESULTS) {
    fail('processing_capacity')
  }
  const projected: ProcessingJobDto['proposals'] = []
  for (const proposal of proposals) {
    if (isSessionMessage(proposal)) {
      if (!isSessionInput(manifest)) {
        fail('retained_proposal_binding_invalid')
      }
      // The propose tool checked delivery; a citation still names a real version of this batch.
      const batchVersions = await loadBatchVersions(manifest.batch_id)
      const value = retainedSessionProposal(
        proposal,
        job.subjectId,
        manifest,
        batchLots,
        batchVersions,
      )
      projected.push({ id: proposal.id, message_id: proposal.messageId, value })
      continue
    }
    if (isSessionInput(manifest)) {
      fail('retained_proposal_binding_invalid')
    }
    const value = retainedProposalValue(
      proposal,
      job.subjectId ?? fail('retained_proposal_binding_invalid'),
      manifest,
    )
    await verifyRetainedResearchSources(
      client,
      config,
      manifest,
      {
        attemptId: proposal.attemptId,
        commandId: proposal.commandId,
        inputSha256: proposal.manifestDigest.toString('hex'),
      },
      value,
    )
    projected.push({ id: proposal.id, message_id: proposal.messageId, value })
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
    return {
      id: question.id,
      job_id: question.jobId,
      attempt_id: question.attemptId,
      input_sha256: question.manifestDigest.toString('hex'),
      revision: question.revision.toString(),
      state: stale ? 'superseded' : question.state,
      ...questionContent(question, job.subjectId, batchSubjects, figureStates),
      ...(question.askedAt ? { asked_at: question.askedAt.toISOString() } : {}),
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

export async function processingSnapshot(
  client: PoolClient,
  config: ProcessingConfig,
  capture: CaptureSnapshotDto,
  /**
   * The batch's own read says whether Start fresh would be accepted; summaries skip it. Without
   * `sessions`, no session table is read: jobs carry no session state, status line or questions
   * (whose answers come from the session inbox).
   */
  { startFresh = false, sessions = true }: { startFresh?: boolean; sessions?: boolean } = {},
): Promise<ProcessingSnapshotDto> {
  const retainedJobs = await selectedJobs(client, capture.id)
  const media = await readProcessingMediaScopes(client, config, capture, lotSubjects(retainedJobs))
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
  const eligibility = startFresh
    ? await startFreshEligibility(client, config, sessionJobIds, {
        captures: new Map([[capture.id, capture]]),
        lotMedia: media,
      })
    : new Map<string, StartFreshEligibilityDto>()

  const continuations = await readContinuations(
    client,
    config,
    retainedJobs
      .filter((job) => sessionStates.get(job.attemptId))
      .map((job) => ({ attemptId: job.attemptId, jobId: job.id })),
    eligibility,
  )

  const groupedProposals = await proposalsByJob(
    client,
    retainedJobs.map((job) => job.id),
  )
  // A lot back in the queue keeps the questions its earlier sessions asked, for their Answered folds.
  const waiting = await unclaimedJobs(client, capture.id)
  const groupedQuestions = sessions
    ? await questionsByJob(
        client,
        [...retainedJobs, ...waiting].map((job) => job.id),
      )
    : new Map<string, RetainedQuestionRow[]>()
  const allQuestionIds: string[] = []
  for (const job of [...retainedJobs, ...waiting]) {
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

  const jobs: ProcessingJobDto[] = []
  for (const job of retainedJobs) {
    const sessionState = sessionStates.get(job.attemptId)
    const continuation = continuations.get(viewKey({ attemptId: job.attemptId, jobId: job.id }))
    const latestStatus = statuses.get(job.attemptId)
    const currency = await inputCurrency(client, config, job, capture, jobMedia(media, job))
    const state = currentJobState(job, currency)
    const proposals = (
      await projectProposalsForJob(
        client,
        config,
        job,
        groupedProposals.get(job.id) ?? [],
        batchLots,
        loadBatchVersions,
      )
    ).map((proposal) => {
      const currentnessState = currentness.get(proposal.id)
      return currentnessState ? { ...proposal, currentness: currentnessState } : proposal
    })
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
      ...(sessionState ? { session_state: sessionState } : {}),
      ...(continuation ? { continuation } : {}),
      ...(latestStatus ? { latest_status: latestStatus } : {}),
      ...(sessionState ? { earlier_sessions: earlier.get(job.id) ?? 0 } : {}),
      ...(eligibility.has(job.id) ? { start_fresh: eligibility.get(job.id)! } : {}),
      proposals,
      questions,
    })
  }
  // TODO(#454): a lot whose queue entry was cancelled before a claim is in neither list.
  for (const job of waiting) {
    jobs.push({
      id: job.id,
      subject_id: job.subjectId,
      stage: job.stage,
      revision: job.revision.toString(),
      state: 'unclaimed',
      // Cancel takes an unclaimed lot by its job and revision.
      can_cancel: !capture.archived,
      proposals: [],
      questions: projectQuestionsForJob(
        { attemptId: null, subjectId: job.subjectId },
        groupedQuestions.get(job.id) ?? [],
        'unclaimed',
        batchSubjects,
        figureStates,
      ),
    })
  }
  const configured = Buffer.byteLength(config.channelSecret) >= MIN_CHANNEL_SECRET_BYTES
  const snapshot: ProcessingSnapshotDto = {
    runner_status: configuredRunnerStatus(configured, config),
    batch_id: capture.id,
    capture_revision: capture.revision,
    jobs,
    cursor: capture.cursor,
    ...((await pausedAmong(client, [capture.id])).size ? { paused: true as const } : {}),
    ...((await batchInputVersion(client, config, capture.id)) === 'bench-intake-input/7'
      ? { pipeline: 'match' as const }
      : {}),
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

async function heldLaneJob(client: PoolClient, config: ProcessingConfig, attemptId: string) {
  const jobs = await selectOwnedAttemptJob(
    client,
    attemptId,
    config.actorId,
    config.targetId,
    config.targetContextId,
  )
  return jobs[0]
}

function activityJob(
  job: SelectedJob,
  currency: InputCurrency,
  occupiesLane: boolean,
): ProcessingActivityDto['jobs'][number] {
  const state = occupiesLane ? job.attemptState : currentJobState(job, currency)
  return {
    batch_id: job.batchId,
    job_id: job.id,
    attempt_id: job.attemptId,
    state,
    input_current: currency.current,
    ...(currency.blockedCode ? { blocked_code: currency.blockedCode } : {}),
    ...(jobParked({ state, attemptState: job.attemptState }) ? { parked: true as const } : {}),
    occupies_lane: occupiesLane,
  }
}

/** A stale dependency never implies that the observed worker or its account claim has stopped. */
export async function processingActivity(
  client: PoolClient,
  config: ProcessingConfig,
): Promise<ProcessingActivityDto> {
  const laneRows = await selectActorLanes(client, config.actorId)
  const heldAttemptId = laneRows[0]?.attemptId ?? null
  const jobs: ProcessingActivityDto['jobs'] = []

  // Put the held lane first so truncation never hides an account claim. A foreign target/context
  // contributes only the safe aggregate busy flag, never its batch or attempt identifiers.
  if (heldAttemptId) {
    const held = await heldLaneJob(client, config, heldAttemptId)
    if (held) {
      const capture = await captureInTransaction(client, config, held.batchId)
      const media = await readProcessingMediaScopes(
        client,
        config,
        capture.snapshot,
        lotSubjects([held]),
      )
      const currency = await inputCurrency(
        client,
        config,
        held,
        capture.snapshot,
        jobMedia(media, held),
      )
      jobs.push(activityJob(held, currency, true))
    }
  }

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
    const capture = await captureInTransaction(client, config, batch.batchId)
    const retainedJobs = await selectedJobs(client, batch.batchId)
    const media = await readProcessingMediaScopes(
      client,
      config,
      capture.snapshot,
      lotSubjects(retainedJobs),
    )
    for (const job of retainedJobs) {
      if (job.attemptId === heldAttemptId) {
        continue
      }
      const currency = await inputCurrency(
        client,
        config,
        job,
        capture.snapshot,
        jobMedia(media, job),
      )
      if (activeStates.has(currentJobState(job, currency))) {
        jobs.push(activityJob(job, currency, false))
      }
    }
    if (jobs.length > MAX_JOBS_PER_BATCH) {
      truncated = true
      break
    }
  }

  const activity = {
    jobs: jobs.slice(0, MAX_JOBS_PER_BATCH),
    lane_occupied: heldAttemptId !== null,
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
  for (const job of retainedJobs) {
    const currency = await inputCurrency(client, config, job, capture, jobMedia(media, job))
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
      open_questions: openCountByJob.get(job.id) ?? 0,
    })),
  }
}

/** Inbox observations reuse the destination's exact currentness and supersession policy. */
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
  const profileId = decodeJobInput(bytes, digest).profile_id
  return profileId === 'native-agent/1' ||
    profileId === 'native-agent/2' ||
    profileId === 'shared-vm-agent/4' ||
    profileId === 'shared-vm-agent/3' ||
    profileId === 'shared-vm-agent/2' ||
    profileId === 'shared-vm-agent/1'
    ? 'native_unverified'
    : 'fixture_only'
}

type QuestionContent =
  | Pick<ProcessingQuestionV1Dto, 'subject_id' | 'spec' | 'fields' | 'assumption'>
  | Pick<
      ProcessingQuestionV2Dto,
      'subject_id' | 'schema_version' | 'fields' | 'title' | 'reason' | 'steps' | 'figures'
    >

/**
 * Each question's content once, in its version's shape. Session questions also carry the fields
 * they affect and their assumptions; an earlier runner question has neither.
 */
function questionContent(
  question: RetainedQuestionSeal & { id: string },
  subjectId: string | null,
  batchSubjects: ReadonlySet<string>,
  figureStates: FigureStates,
): QuestionContent {
  if (!isSessionMessage(question)) {
    const spec = retainedQuestionSpec(
      question,
      subjectId ?? fail('retained_question_binding_invalid'),
    )
    return {
      subject_id: spec.subject_id,
      spec: { kind: spec.kind, prompt: spec.prompt, reason: spec.reason },
    }
  }
  const ask = retainedSessionQuestion(question, subjectId, batchSubjects)
  // Only the lead session may ask about the whole batch.
  const askedSubject =
    ask.subject_id ?? (subjectId === null ? null : fail('retained_question_binding_invalid'))
  if ('steps' in ask) {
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
  return {
    subject_id: askedSubject,
    spec: { kind: ask.kind, prompt: ask.prompt, reason: ask.reason },
    fields: ask.fields,
    assumption: ask.assumption,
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
      fail('retained_question_figure_missing')
    }
    return { ...figure, ...state! }
  })
}

function configuredRunnerStatus(
  configured: boolean,
  config: ProcessingConfig,
): ProcessingSnapshotDto['runner_status'] {
  if (!configured) {
    return 'unconfigured'
  }
  return config.profileId === 'native-agent/1' ||
    config.profileId === 'native-agent/2' ||
    config.profileId === 'shared-vm-agent/4' ||
    config.profileId === 'shared-vm-agent/3' ||
    config.profileId === 'shared-vm-agent/1'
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
  // A /7 output published under a Match outcome, identity or binding the lot has moved on from,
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
