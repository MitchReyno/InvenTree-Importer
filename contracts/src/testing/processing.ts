import type { CaptureSnapshotDto } from '../capture.ts'
import type { ProcessingJobDto, ProcessingSnapshotDto } from '../processing.ts'
import { ProcessingJob } from '../processing.ts'
import { checked, checkedPart } from './checked.ts'
import { TEST_IDS } from './ids.ts'
import { checkEvents, checkRaise, raised } from './steps.ts'

/**
 * A queued Research job for the default lot. The read always says whether it can be cancelled; a
 * queued current attempt of a live batch can (`canCancelProcessingAttempt`, `processing/state.ts`).
 */
export function processingJob(overrides: Partial<ProcessingJobDto> = {}): ProcessingJobDto {
  return checkedPart('ProcessingJob', ProcessingJob, {
    id: TEST_IDS.job,
    subject_id: TEST_IDS.lot,
    stage: 'research',
    revision: '1',
    state: 'queued',
    attempt_id: TEST_IDS.attempt,
    input_sha256: 'a'.repeat(64),
    attempt_number: '1',
    qualification: 'native_unverified',
    can_cancel: true,
    proposals: [],
    questions: [],
    ...overrides,
  })
}

/**
 * The Processing read of `capture`: its cursor and Capture revision are Capture's, because the
 * server reads both in one transaction and copies them (`processingSnapshot`,
 * `intake-server/src/processing/read.ts`).
 */
export function processingSnapshot(
  capture: CaptureSnapshotDto,
  overrides: Partial<Omit<ProcessingSnapshotDto, 'cursor' | 'capture_revision' | 'batch_id'>> = {},
): ProcessingSnapshotDto {
  const read: ProcessingSnapshotDto = checked('ProcessingSnapshot', {
    batch_id: capture.id,
    capture_revision: capture.revision,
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
 * reads both in one transaction (`processingSnapshot`, `processing/read.ts`): the batch, revision and
 * cursor are Capture's, a job's subject is one of its lots or Parts, an unclaimed job carries no attempt, and
 * on an archived batch nothing can be cancelled and every attempt is superseded (`canCancelProcessingAttempt`, `processing/state.ts`).
 */
export function processingProblem(
  read: ProcessingSnapshotDto,
  capture: CaptureSnapshotDto,
): string | undefined {
  if (
    read.batch_id !== capture.id ||
    read.capture_revision !== capture.revision ||
    read.cursor.stream_id !== capture.cursor.stream_id ||
    read.cursor.sequence !== capture.cursor.sequence
  ) {
    return "batch, revision and cursor are not the Capture read's"
  }
  const subjects = new Set([...capture.lots, ...capture.parts].map((subject) => subject.id))
  const stranger = read.jobs.find((job) => job.subject_id !== null && !subjects.has(job.subject_id))
  if (stranger) {
    return `job ${stranger.id} subject is not in the batch`
  }
  // An unclaimed lot has a job and no attempt yet (`read.ts`, the `waiting` rows).
  const halfClaimed = read.jobs.find(
    (job) =>
      (job.state === 'unclaimed') !== (job.attempt_id === undefined) ||
      (job.state === 'unclaimed' &&
        (job.input_sha256 !== undefined ||
          job.attempt_number !== undefined ||
          job.qualification !== undefined ||
          job.proposals.length > 0)),
  )
  if (halfClaimed) {
    return `job ${halfClaimed.id} mixes unclaimed and attempt fields`
  }
  if (capture.archived) {
    const cancellable = read.jobs.find((job) => job.can_cancel)
    if (cancellable) {
      return `job ${cancellable.id} can be cancelled on an archived batch`
    }
    // Archiving makes every attempt's input stale (`inputCurrency`, `processing/job-state.ts`).
    const live = read.jobs.find((job) => job.state !== 'unclaimed' && job.state !== 'superseded')
    if (live) {
      return `job ${live.id} is ${live.state} on an archived batch, not superseded`
    }
  }
  return undefined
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
 * (`intake-server/src/processing/session-replacement.ts`); pausing a batch's agents commits an
 * event and raises nothing (`intake-server/src/agents/pause.ts`). The stream is Capture's too, so a
 * fixture serving both reads steps Capture by the same events.
 */
export interface ProcessingStep {
  events: number
  /** How far each named job's revision rises, by job ID. */
  jobs?: Readonly<Record<string, number>>
  /**
   * The Capture read after the same step, when it edits Capture too: an answer applies its Capture
   * edit and publishes `processing_changed` in one transaction (`processing/answers.ts`). Its cursor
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
  const jobs = step.jobs ?? {}
  Object.values(jobs).forEach(checkRaise)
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
    cursor,
    jobs: before.jobs.map((job) =>
      jobs[job.id] ? { ...job, revision: raised(job.revision, jobs[job.id]) } : job,
    ),
  }
  const after = change(structuredClone(stepped))
  const steppedJobs = new Map(stepped.jobs.map((job) => [job.id, job.revision]))
  const owned =
    after.cursor.stream_id === stepped.cursor.stream_id &&
    after.cursor.sequence === stepped.cursor.sequence &&
    after.capture_revision === stepped.capture_revision &&
    after.jobs.every((job) => job.revision === (steppedJobs.get(job.id) ?? '1'))
  if (!owned) {
    throw new Error(
      'processing_step_owns_revisions: set job revisions and the cursor through the step',
    )
  }
  // Queueing a job publishes `processing_changed` (`processing/commands.ts`).
  const queued = after.jobs.find((job) => !steppedJobs.has(job.id))
  if (queued && step.events === 0) {
    throw new Error(`processing_step_events: job ${queued.id} was queued without an event`)
  }
  const read = checked('ProcessingSnapshot', after)
  if (step.capture) {
    refuseImpossible(read, step.capture)
  }
  return read
}
