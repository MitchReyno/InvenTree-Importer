import type { PoolClient } from 'pg'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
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
import { commands } from '#/db/schema.ts'
import { captureInTransaction } from '#/capture/repository.ts'
import type { ProcessingConfig } from './attempts.ts'
import { readProcessingMediaScopes } from './media.ts'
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
} from './retained.ts'
import { decodeJobInput, isSessionInput } from './session-input.ts'
import { agentSessions } from '#/agents/schema.ts'
import { mediaVersions } from '#/media/schema.ts'
import { crashedStop, readContinuations, viewKey } from '#/agents/session/continuation.ts'
import { crashLimitSql } from '#/agents/session/crash-limit.ts'
import { startFreshEligibility } from './start-fresh-eligibility.ts'
import { latestStatuses } from '#/agents/tools/outbox.ts'
import { verifyRetainedResearchSources } from './research-sources.ts'
import { canCancelProcessingAttempt } from './state.ts'
import { processingJobs, processingAttempts, processingInputs, processingLanes } from './schema.ts'
import { activeSubjectJobs, countSteps, retiredLotIds } from './steps.ts'
import { pausedAmong } from '#/agents/pause.ts'
import { batchInputVersion } from './stage-policy.ts'
import { answeredQuestionFacts } from './answered-questions.ts'
import { budgetAnswers } from './answer-summary.ts'
import { questionFigureStatesForQuestions, type FigureStates } from './question-figures.ts'
import { onBrokenBasis } from './identity-basis.ts'
import {
  currentJobState,
  inputCurrency,
  jobColumns,
  jobMedia,
  jobParked,
  lotSubjects,
  selectedJobs,
  staleOpenQuestion,
  unclaimedJobs,
  type InputCurrency,
  type SelectedJob,
} from './job-state.ts'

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
    const rows = await client.query<{
      id: string
      attempt_id: string
      message_id: string
      value_bytes: Buffer
      value_digest: Buffer
      job_id: string
      command_id: string
      manifest_digest: Buffer
      envelope_bytes: Buffer
      envelope_digest: Buffer
      disposition: string
    }>(
      `WITH ranked AS (
         SELECT
           p.id, p.attempt_id, p.message_id, p.value_bytes, p.value_digest,
           member.job_id, a.command_id,
           i.manifest_digest,
           m.envelope_bytes, m.envelope_digest, m.disposition,
           ROW_NUMBER() OVER (PARTITION BY member.job_id ORDER BY p.id) AS rn
         FROM public.processing_proposal p
         INNER JOIN public.processing_attempt a ON a.id = p.attempt_id
         INNER JOIN public.processing_attempt_lot member
           ON member.attempt_id = a.id AND member.job_id = public.processing_proposal_job(p.id)
         INNER JOIN public.processing_job j ON j.id = member.job_id AND j.current_attempt_id = a.id
         INNER JOIN public.processing_input i ON i.id = member.input_id
         INNER JOIN public.processing_message m ON m.id = p.message_id
         WHERE member.job_id = ANY($1::uuid[])
       )
       SELECT id, attempt_id, message_id, value_bytes, value_digest,
              job_id, command_id, manifest_digest, envelope_bytes, envelope_digest, disposition
       FROM ranked
       WHERE rn <= $2
       ORDER BY job_id, id`,
      [chunk, perJobCap],
    )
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
    const rows = await client.query<{
      id: string
      batch_id: string
      job_id: string
      attempt_id: string
      message_id: string
      input_id: string
      revision: string
      state: ProcessingQuestionDto['state']
      spec_bytes: Buffer
      spec_digest: Buffer
      asked_at: Date | null
      command_id: string
      manifest_digest: Buffer
      envelope_bytes: Buffer
      envelope_digest: Buffer
      disposition: string
    }>(
      `WITH ranked AS (
         SELECT
           q.id, q.batch_id, q.job_id, q.attempt_id, q.message_id, q.input_id,
           q.revision, q.state, q.spec_bytes, q.spec_digest, q.asked_at,
           a.command_id,
           i.manifest_digest,
           m.envelope_bytes, m.envelope_digest, m.disposition,
           ROW_NUMBER() OVER (PARTITION BY q.job_id ORDER BY q.asked_at ASC NULLS LAST, q.id) AS rn
         FROM public.processing_question q
         INNER JOIN public.processing_attempt a ON a.id = q.attempt_id
         INNER JOIN public.processing_input i ON i.id = q.input_id
         INNER JOIN public.processing_message m ON m.id = q.message_id
         WHERE q.job_id = ANY($1::uuid[])
       )
       SELECT id, batch_id, job_id, attempt_id, message_id, input_id,
              revision, state, spec_bytes, spec_digest, asked_at,
              command_id, manifest_digest, envelope_bytes, envelope_digest, disposition
       FROM ranked
       WHERE rn <= $2
       ORDER BY job_id, rn`,
      [chunk, perJobCap],
    )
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
  const result = await client.query<{ job_id: string; earlier: string }>(
    `SELECT m.job_id, count(*)::text AS earlier
       FROM public.processing_attempt_lot m
       JOIN public.agent_session s ON s.attempt_id = m.attempt_id
       JOIN unnest($1::uuid[], $2::uuid[]) AS job(id, current_attempt_id) ON job.id = m.job_id
      WHERE s.session_state IS NOT NULL
        AND m.attempt_id <> job.current_attempt_id
      GROUP BY m.job_id`,
    [jobs.map((job) => job.id), jobs.map((job) => job.attemptId)],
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
          await executeDatabaseQuery(
            queryDatabase(client)
              .select({ attemptId: agentSessions.attemptId, state: agentSessions.sessionState })
              .from(agentSessions)
              .where(
                inArray(
                  agentSessions.attemptId,
                  retainedJobs.map((job) => job.attemptId),
                ),
              ),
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
      existing = executeDatabaseQuery(
        queryDatabase(client)
          .select({
            versionId: mediaVersions.id,
            evidenceId: mediaVersions.evidenceId,
            blobDigest: mediaVersions.blobDigest,
          })
          .from(mediaVersions)
          .where(eq(mediaVersions.batchId, batchId)),
      ).then((rows) =>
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
  const jobs = await executeDatabaseQuery(
    queryDatabase(client)
      .select(jobColumns)
      .from(processingJobs)
      .innerJoin(processingAttempts, eq(processingAttempts.jobId, processingJobs.id))
      .innerJoin(processingInputs, eq(processingInputs.id, processingAttempts.inputId))
      .innerJoin(commands, eq(commands.id, processingAttempts.commandId))
      .where(
        and(
          eq(processingAttempts.id, attemptId),
          eq(commands.actorId, config.actorId),
          eq(commands.targetId, config.targetId),
          eq(commands.targetContextId, config.targetContextId),
        ),
      ),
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
  const laneRows = await executeDatabaseQuery(
    queryDatabase(client)
      .select({ attemptId: processingLanes.attemptId })
      .from(processingLanes)
      .where(eq(processingLanes.actorId, config.actorId)),
  )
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

  const batches = await executeDatabaseQuery(
    queryDatabase(client)
      .selectDistinct({ batchId: processingJobs.batchId })
      .from(processingJobs)
      .innerJoin(processingAttempts, eq(processingAttempts.id, processingJobs.currentAttemptId))
      .innerJoin(commands, eq(commands.id, processingAttempts.commandId))
      .where(
        and(
          inArray(processingJobs.state, [...activeStates]),
          eq(commands.actorId, config.actorId),
          eq(commands.targetId, config.targetId),
          eq(commands.targetContextId, config.targetContextId),
        ),
      )
      .orderBy(processingJobs.batchId)
      .limit(MAX_ACTIVITY_BATCHES + 1),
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
  /** An interrupted job's continuation when it is crash-limited (`crashedStop`). */
  continuation?: ReturnType<typeof crashedStop>
  open_questions: number
}

/** An interrupted job's session state, and its continuation when it is crash-limited. */
function sessionOf(
  session: { state: ProcessingJobDto['session_state'] | null; crashLimited: boolean } | undefined,
) {
  if (!session?.state) {
    return {}
  }
  const continuation = crashedStop(session.state, session.crashLimited)
  return { session_state: session.state, ...(continuation ? { continuation } : {}) }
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
      const rows = await client.query<{ job_id: string; open_count: number }>(
        `SELECT job_id, COUNT(*)::int AS open_count
         FROM public.processing_question
         WHERE batch_id = $1 AND state = 'open' AND attempt_id = ANY($2::uuid[])
         GROUP BY job_id`,
        [capture.id, chunk],
      )
      for (const row of rows.rows) {
        openCountByJob.set(row.job_id, row.open_count)
      }
    }
  }
  const interrupted = evaluated.filter(({ state }) => state === 'interrupted')
  const interruptedSessions = new Map(
    interrupted.length
      ? (
          await executeDatabaseQuery(
            queryDatabase(client)
              .select({
                attemptId: agentSessions.attemptId,
                state: agentSessions.sessionState,
                crashLimited: sql<boolean>`${sql.raw(crashLimitSql('agent_session'))}`,
              })
              .from(agentSessions)
              .where(
                inArray(
                  agentSessions.attemptId,
                  interrupted.map(({ job }) => job.attemptId),
                ),
              ),
          )
        ).map((row) => [row.attemptId, row])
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
      // Per job: a lot cancelled out of a group keeps the attempt, not its session's standing.
      ...(state === 'interrupted' ? sessionOf(interruptedSessions.get(job.attemptId)) : {}),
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
  const retained = await executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: processingJobs.id })
      .from(processingJobs)
      .where(eq(processingJobs.batchId, capture.id))
      .limit(1),
  )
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

type Currentness = NonNullable<ProcessingJobDto['proposals'][number]['currentness']>

/** A session proposal's staleness and the open questions that make it provisional. */
export interface ProposalCurrentnessFacts {
  stale: Extract<Currentness, { state: 'stale' }>['reason'] | null
  /** Open questions of current attempts on the same subject sharing one of its fields. */
  provisionalQuestionIds: string[]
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
  const rows = await client.query<{
    id: string
    stale: ProposalCurrentnessFacts['stale']
    provisional_question_ids: string[]
  }>(
    `SELECT p.id, s.reason AS stale,
       ARRAY(
         SELECT q.id FROM public.processing_question q JOIN public.processing_job qj ON qj.id=q.job_id
         WHERE q.batch_id=$1 AND q.state='open' AND q.attempt_id=qj.current_attempt_id
           AND (convert_from(q.spec_bytes,'UTF8')::jsonb->'fields')
               ?| ARRAY(SELECT jsonb_array_elements_text(p.relies_on->'fields'))
           AND COALESCE((convert_from(q.spec_bytes,'UTF8')::jsonb->>'subject_id')::uuid, qj.subject_id)
               = COALESCE(j.subject_id, (convert_from(p.value_bytes,'UTF8')::jsonb->>'subject_id')::uuid)
         ORDER BY q.id
       ) AS provisional_question_ids
     FROM public.processing_proposal p
     JOIN public.processing_attempt a ON a.id=p.attempt_id
     JOIN public.processing_job j ON j.id=public.processing_proposal_job(p.id)
     LEFT JOIN public.processing_proposal_stale s ON s.proposal_id=p.id
     WHERE j.batch_id=$1 AND p.relies_on IS NOT NULL
       AND ($2::uuid[] IS NULL OR p.id = ANY($2::uuid[]))`,
    [batchId, proposalIds ? [...proposalIds] : null],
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
  const rows = await client.query<{ id: string }>(
    `WITH RECURSIVE moved(id) AS (
       SELECT pm.proposal_id FROM public.processing_proposal_match pm
       JOIN public.processing_match m ON m.lot_id=pm.lot_id
       WHERE m.batch_id=$1 AND (m.outcome_revision IS DISTINCT FROM pm.outcome_revision
         OR m.identity_revision IS DISTINCT FROM pm.identity_revision
         OR public.processing_match_binding(pm.lot_id) IS DISTINCT FROM pm.binding)
       UNION
       SELECT p.id FROM public.processing_proposal p
       JOIN public.processing_attempt a ON a.id=p.attempt_id
       JOIN moved ON p.relies_on->'sources' @> jsonb_build_array(
         jsonb_build_object('kind','proposal','proposal_id',moved.id::text))
       WHERE a.batch_id=$1
     )
     SELECT id FROM moved`,
    [batchId],
  )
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
