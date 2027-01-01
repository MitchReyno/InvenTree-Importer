import { Type, type Static } from '@sinclair/typebox'
import type { CaptureSnapshotDto } from '../capture.ts'
import type {
  ExamineFactsV1Dto,
  ExamineIdentityV2Dto,
  ProcessingJobDto,
  ProcessingSnapshotDto,
} from '../processing.ts'
import { ExamineFactsV1, ExamineIdentityV2, ProcessingJob } from '../processing.ts'
import { checkedCapture } from './capture.ts'
import { checked, checkedArgument, checkedPart } from './checked.ts'
import { TEST_IDS } from './ids.ts'
import { checkEvents, ProcessingStepInput, raised } from './steps.ts'

const JobOptions = Type.Object(
  { ended: Type.Optional(Type.Boolean()) },
  { additionalProperties: false },
)

/**
 * A queued Research job for the default lot. The read always says whether it can be cancelled; a
 * queued current attempt of a live batch can (`canCancelProcessingAttempt`, `processing/state.service.ts`).
 * An unclaimed job gets no attempt defaults, as its row carries none (`processing/read.service.ts`),
 * nor does one whose wait `ended` without a session, which names a reason exactly when it failed.
 */
export function processingJob(
  overrides: Partial<ProcessingJobDto> = {},
  options: Static<typeof JobOptions> = {},
): ProcessingJobDto {
  const { ended = false } = checkedPart('ProcessingJob options', JobOptions, options)
  checkedArgument('ProcessingJob', overrides)
  const attempt =
    overrides.state === 'unclaimed' || ended
      ? {}
      : {
          attempt_id: TEST_IDS.attempt,
          input_sha256: 'a'.repeat(64),
          attempt_number: '1',
          qualification: 'native_unverified' as const,
        }
  const job: ProcessingJobDto = checkedPart('ProcessingJob', ProcessingJob, {
    id: TEST_IDS.job,
    subject_id: TEST_IDS.lot,
    stage: 'research',
    revision: '1',
    state: 'queued',
    ...attempt,
    can_cancel: !ended,
    ...(ended && overrides.state === 'failed' ? { blocked_code: 'media_input_capacity' } : {}),
    proposals: [],
    questions: [],
    ...overrides,
  })
  const shape = jobsProblem([job])
  if (shape) {
    throw new Error(`ProcessingJob refuses the built value: ${shape}`)
  }
  return job
}

/** The default lot's photo, as a proposal relies on it and as a value names it. */
const examinePhoto = {
  kind: 'media_version' as const,
  evidence_id: TEST_IDS.evidence,
  version_id: TEST_IDS.version,
  sha256: 'b'.repeat(64),
}
const examinePhotoReference = { kind: 'media_version' as const, version_id: TEST_IDS.version }
const examineObservationSet = {
  kind: 'observation_set' as const,
  lot_id: TEST_IDS.lot,
  version: '1',
}

/** Examine's identity of the default lot: one candidate read from its photo. */
export function examineIdentity(
  overrides: Partial<ExamineIdentityV2Dto> = {},
): ExamineIdentityV2Dto {
  checkedArgument('ExamineIdentityV2', overrides)
  return structuredClone(
    checkedPart('ExamineIdentityV2', ExamineIdentityV2, {
      schema_version: 'examine-identity/2',
      subject_id: TEST_IDS.lot,
      summary: 'A bag of 1N4148 diodes.',
      sources: [examinePhoto],
      relies_on: { fields: ['identity'], sources: [examinePhoto, examineObservationSet] },
      markings: [{ observation_id: TEST_IDS.observation, text: ['1N4148'] }],
      candidates: [{ mpn: '1N4148', confidence: 'high', sources: [examinePhotoReference] }],
      ...overrides,
    }),
  )
}

/** Examine's facts for the default lot: a quantity counted in its photo. */
export function examineFacts(overrides: Partial<ExamineFactsV1Dto> = {}): ExamineFactsV1Dto {
  checkedArgument('ExamineFactsV1', overrides)
  return structuredClone(
    checkedPart('ExamineFactsV1', ExamineFactsV1, {
      schema_version: 'examine-facts/1',
      subject_id: TEST_IDS.lot,
      summary: 'Ten diodes in a bag.',
      sources: [examinePhoto],
      relies_on: { fields: ['quantity'], sources: [examinePhoto, examineObservationSet] },
      quantity: {
        value: '10',
        basis: 'Counted in the photo.',
        confidence: 'high',
        sources: [examinePhotoReference],
      },
      ...overrides,
    }),
  )
}

const PROCESSING_OWNED = ['batch_id', 'capture_revision', 'archived', 'cursor']

/**
 * The Processing read of `capture`: its cursor, revision and archive are Capture's, because the
 * server reads both in one transaction and copies them (`processingSnapshot`,
 * `intake-server/src/processing/read.service.ts`).
 */
export function processingSnapshot(
  capture: CaptureSnapshotDto,
  overrides: Partial<
    Omit<ProcessingSnapshotDto, 'cursor' | 'capture_revision' | 'batch_id' | 'archived'>
  > = {},
): ProcessingSnapshotDto {
  // Every value the caller supplies is checked before anything is derived from it.
  checkedCapture(capture)
  checkedArgument('ProcessingSnapshot', overrides)
  // The read's batch, revision and cursor are always Capture's, so an override may not set them.
  const owned = PROCESSING_OWNED.find((field) => Object.hasOwn(overrides, field))
  if (owned) {
    throw new Error(
      `ProcessingSnapshot refuses the built value: /${owned} is set from the Capture read`,
    )
  }
  const read: ProcessingSnapshotDto = checked('ProcessingSnapshot', {
    batch_id: capture.id,
    capture_revision: capture.revision,
    archived: capture.archived,
    runner_status: 'native_unverified' as const,
    jobs: [],
    cursor: capture.cursor,
    ...overrides,
  })
  refuseImpossible(read, capture)
  return read
}

/**
 * Why `read` is not the Processing read the server builds from `capture`, or undefined. The server
 * reads both in one transaction (`processingSnapshot`, `processing/read.service.ts`): the batch, revision and
 * cursor are Capture's, a job's subject is one of its lots or Parts, an unclaimed job carries no attempt, and
 * on an archived batch nothing can be cancelled and every attempt is superseded (`canCancelProcessingAttempt`, `processing/state.service.ts`).
 */
export function processingProblem(
  read: ProcessingSnapshotDto,
  capture: CaptureSnapshotDto,
): string | undefined {
  if (
    read.batch_id !== capture.id ||
    read.capture_revision !== capture.revision ||
    read.archived !== capture.archived ||
    read.cursor.stream_id !== capture.cursor.stream_id ||
    read.cursor.sequence !== capture.cursor.sequence
  ) {
    return "batch, revision, archive and cursor are not the Capture read's"
  }
  const subjects = new Set([...capture.lots, ...capture.parts].map((subject) => subject.id))
  const stranger = read.jobs.find((job) => job.subject_id !== null && !subjects.has(job.subject_id))
  if (stranger) {
    return `job ${stranger.id} subject is not in the batch`
  }
  const shape = jobsProblem(read.jobs)
  if (shape) {
    return shape
  }
  // An unclaimed row can be cancelled exactly when the batch is not archived (`processing/read.service.ts`).
  const unclaimed = read.jobs.find(
    (job) => job.state === 'unclaimed' && job.can_cancel !== !capture.archived,
  )
  if (unclaimed) {
    return `job ${unclaimed.id} is unclaimed with can_cancel ${unclaimed.can_cancel}`
  }
  if (capture.archived) {
    const cancellable = read.jobs.find((job) => job.can_cancel)
    if (cancellable) {
      return `job ${cancellable.id} can be cancelled on an archived batch`
    }
    // No archived batch takes a message (`jobsTakingMessages`, `agents/tools/inbox.service.ts`).
    const messaged = read.jobs.find((job) => job.chat_eligible)
    if (messaged) {
      return `job ${messaged.id} takes messages on an archived batch`
    }
    // Archiving makes every attempt's input stale (`inputCurrency`, `processing/jobs/job-state.service.ts`).
    const live = read.jobs.find((job) => job.state !== 'unclaimed' && job.state !== 'superseded')
    if (live) {
      return `job ${live.id} is ${live.state} on an archived batch, not superseded`
    }
  }
  return undefined
}

/**
 * The fields of a job with no attempt, unclaimed or ended before a claim: the server's rows for them
 * (`read.service.ts`) carry only these. An unclaimed one may name what in its inputs keeps it waiting
 * (`waitingInputBlocker` in `processing/model.ts`). Both keep questions and outputs of earlier attempts.
 */
const UNCLAIMED_FIELDS = new Set([
  'id',
  'subject_id',
  'stage',
  'revision',
  'state',
  'can_cancel',
  'blocked_code',
  'proposals',
  'questions',
])

const WAITING_BLOCKERS = new Set(['unsupported_processing_input', 'retained_evidence_required'])

/** The states a wait ends in when no session took the lot (`processing_job_unclaimed_check`). */
const ENDED_STATES: ReadonlySet<string> = new Set(['superseded', 'cancelled', 'failed'])

const CLAIMED_FIELDS = ['attempt_id', 'input_sha256', 'attempt_number', 'qualification'] as const

/** Why a job is neither an unclaimed row nor a claimed attempt, or undefined. */
export function jobsProblem(jobs: ProcessingJobDto[]): string | undefined {
  for (const job of jobs) {
    // Exactly the batch-level Examine job has no subject (`processing_job_lead_subject_check`).
    if ((job.subject_id === null) !== (job.stage === 'examine')) {
      return `job ${job.id} is ${job.stage} with subject ${job.subject_id}`
    }
    // Media over a limit is named whether the lot waits or has had a session.
    if (
      job.blocked_code &&
      job.blocked_code !== 'media_input_capacity' &&
      WAITING_BLOCKERS.has(job.blocked_code) !== (job.state === 'unclaimed')
    ) {
      return `job ${job.id} is ${job.state} but blocked by ${job.blocked_code}`
    }
    const ended =
      ENDED_STATES.has(job.state) && CLAIMED_FIELDS.every((field) => job[field] === undefined)
    if (job.state !== 'unclaimed' && !ended) {
      // A claimed row always names its attempt in full (`processing/read.service.ts`).
      const missing = CLAIMED_FIELDS.find((field) => job[field] === undefined)
      if (missing) {
        return `job ${job.id} is ${job.state} with no ${missing}`
      }
      continue
    }
    // Only a Research or Images lot job waits for a claim (`LOT_GROUP_STAGES`, `processing/model.ts`).
    if (job.stage !== 'research' && job.stage !== 'images') {
      return `job ${job.id} is ${job.stage} but has no attempt`
    }
    const extra = Object.keys(job).find((field) => !UNCLAIMED_FIELDS.has(field))
    if (extra) {
      return `job ${job.id} has no attempt but carries ${extra}`
    }
    // A wait fails only for inputs over what one session takes, and no other end gives a reason.
    const reason = job.state === 'failed' ? 'media_input_capacity' : undefined
    if (ended && job.blocked_code !== reason) {
      return `job ${job.id} is ${job.state} but blocked by ${job.blocked_code}`
    }
    if (ended && job.can_cancel) {
      return `job ${job.id} is ${job.state} but can be cancelled`
    }
  }
  return undefined
}

/**
 * A Processing read a builder is given, checked whole before anything is derived from it: the
 * contract, then against `capture` when the read comes with one, else the job shape.
 */
export function checkedProcessing(
  read: ProcessingSnapshotDto,
  capture?: CaptureSnapshotDto,
): ProcessingSnapshotDto {
  checked('ProcessingSnapshot', read)
  const problem = capture ? processingProblem(read, capture) : jobsProblem(read.jobs)
  if (problem) {
    throw new Error(`ProcessingSnapshot refuses the built value: ${problem}`)
  }
  return read
}

function refuseImpossible(read: ProcessingSnapshotDto, capture: CaptureSnapshotDto) {
  const problem = processingProblem(read, capture)
  if (problem) {
    throw new Error(`ProcessingSnapshot refuses the built value: ${problem}`)
  }
}

/**
 * What one Processing step commits on the batch's shared stream. Replacing a session raises its
 * job's revision by one and commits one `processing_changed` event
 * (`intake-server/src/processing/sessions/session-replacement.service.ts`); pausing a batch's agents commits an
 * event and raises nothing (`intake-server/src/agents/pause.service.ts`). The stream is Capture's too, so a
 * fixture serving both reads steps Capture by the same events.
 */
export interface ProcessingStep {
  events: number
  /** How far each named job's revision rises, by job ID. */
  jobs?: Readonly<Record<string, number>>
  /**
   * The Capture read after the same step, when it edits Capture too: an answer applies its Capture
   * edit and publishes `processing_changed` in one transaction (`processing/questions/answers.service.ts`). Its cursor
   * must be the step's, its revision cannot fall, and the read must pass `processingProblem` with it.
   */
  capture?: CaptureSnapshotDto
}

/** The read after `step`, with `change` applied to everything but job revisions and the cursor. */
export function nextProcessing(
  before: ProcessingSnapshotDto,
  step: ProcessingStep,
  change: (read: ProcessingSnapshotDto) => ProcessingSnapshotDto = (read) => read,
): ProcessingSnapshotDto {
  // Every value the caller supplies is checked before anything is derived from it.
  checkedProcessing(before)
  checkedPart('ProcessingStep', ProcessingStepInput, step)
  if (step.capture) {
    checkedCapture(step.capture)
  }
  const jobs = step.jobs ?? {}
  checkEvents(step.events, Object.keys(jobs).length > 0)
  const known = new Set(before.jobs.map((job) => job.id))
  for (const id of Object.keys(jobs)) {
    if (!known.has(id)) {
      throw new Error(`processing_step_unknown_job: ${id}`)
    }
  }

  const cursor = { ...before.cursor, sequence: raised(before.cursor.sequence, step.events) }
  if (
    step.capture &&
    (step.capture.id !== before.batch_id ||
      step.capture.cursor.stream_id !== cursor.stream_id ||
      step.capture.cursor.sequence !== cursor.sequence ||
      BigInt(step.capture.revision) < BigInt(before.capture_revision) ||
      (step.events === 0 && step.capture.revision !== before.capture_revision))
  ) {
    throw new Error('processing_step_capture: the Capture read is not this batch after this step')
  }

  const stepped: ProcessingSnapshotDto = {
    ...before,
    capture_revision: step.capture?.revision ?? before.capture_revision,
    archived: step.capture?.archived ?? before.archived,
    cursor,
    jobs: before.jobs.map((job) =>
      jobs[job.id] ? { ...job, revision: raised(job.revision, jobs[job.id]) } : job,
    ),
  }
  // The contract first, so a malformed field is named before the rules below read it.
  const after = checked('ProcessingSnapshot', change(structuredClone(stepped)))
  const steppedJobs = new Map(stepped.jobs.map((job) => [job.id, job.revision]))
  const owned =
    after.batch_id === stepped.batch_id &&
    after.cursor.stream_id === stepped.cursor.stream_id &&
    after.cursor.sequence === stepped.cursor.sequence &&
    after.capture_revision === stepped.capture_revision &&
    after.archived === stepped.archived &&
    after.jobs.every((job) => job.revision === (steppedJobs.get(job.id) ?? '1'))
  if (!owned) {
    throw new Error(
      'processing_step_owns_revisions: keep the batch, and set job revisions and the cursor through the step',
    )
  }
  // Queueing a job publishes `processing_changed` (`processing/jobs/jobs.service.ts`).
  const queued = after.jobs.find((job) => !steppedJobs.has(job.id))
  if (queued && step.events === 0) {
    throw new Error(`processing_step_events: job ${queued.id} was queued without an event`)
  }
  // A new attempt on a job raises its revision and commits an event (`session-replacement.service.ts`).
  // TODO(#752): a direct replacement also numbers its attempt one past the prior one.
  const attempts = new Map(before.jobs.map((job) => [job.id, job.attempt_id]))
  const replaced = after.jobs.find(
    (job) => attempts.has(job.id) && attempts.get(job.id) !== job.attempt_id && !jobs[job.id],
  )
  if (replaced) {
    throw new Error(`processing_step_attempt_unraised: job ${replaced.id} changed attempt`)
  }
  const read = after
  const shape = jobsProblem(read.jobs)
  if (shape) {
    throw new Error(`ProcessingSnapshot refuses the built value: ${shape}`)
  }
  if (step.capture) {
    refuseImpossible(read, step.capture)
  }
  return read
}
