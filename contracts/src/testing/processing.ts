import type { CaptureSnapshotDto } from '../capture.ts'
import type { ProcessingJobDto, ProcessingSnapshotDto } from '../processing.ts'
import { ProcessingJob } from '../processing.ts'
import { checked, checkedPart } from './checked.ts'
import { TEST_IDS } from './ids.ts'
import { checkEvents, checkRaise, raised } from './steps.ts'

/** A queued Research job for the default lot. */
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
  return checked('ProcessingSnapshot', {
    batch_id: capture.id,
    capture_revision: capture.revision,
    runner_status: 'native_unverified',
    jobs: [],
    cursor: capture.cursor,
    ...overrides,
  })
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

  const stepped: ProcessingSnapshotDto = {
    ...before,
    cursor: { ...before.cursor, sequence: raised(before.cursor.sequence, step.events) },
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
  return checked('ProcessingSnapshot', after)
}
