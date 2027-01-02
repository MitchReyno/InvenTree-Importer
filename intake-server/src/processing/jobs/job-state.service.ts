import type { PoolClient } from 'pg'
import type {
  CaptureSnapshotDto,
  ProcessingBlockerDto,
  ProcessingStateDto,
} from '@invimport/contracts'
import type { CaptureBinding } from '#/capture/model.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import {
  readProcessingMediaScopes,
  processingMediaFor,
  type ProcessingMediaAvailability,
} from '#/processing/media.service.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { sessionHandlerVersion } from '#/processing/sessions/session-policy.ts'
import {
  selectAttemptedJobs,
  selectFirstTurnsOfOtherVersion,
} from '#/processing/attempts/attempt-state.repository.ts'
import { selectEndedJobs, selectUnclaimedJobs } from './jobs.repository.ts'

/**
 * Whether a job waits for the operator while its attempt doesn't: a lot group member left waiting
 * when its group's turn ended, for Match or its automatic continuation. Every read that counts or
 * shows a waiting job asks this.
 */
export function jobParked(job: { state: string; attemptState: string }) {
  return job.state === 'waiting_for_user' && job.attemptState !== 'waiting_for_user'
}

export async function selectedJobs(client: PoolClient, batchId: string) {
  return selectAttemptedJobs(client, batchId)
}

export type SelectedJob = Awaited<ReturnType<typeof selectedJobs>>[number]

/** Lot jobs waiting for a session: queued, with no attempt until a claim takes them. */
export async function unclaimedJobs(client: PoolClient, batchId: string) {
  return selectUnclaimedJobs(client, batchId)
}

/**
 * Lot jobs whose wait ended before a session took them, such as by Cancel. One that never had a
 * session is among them only if it failed in a live batch: otherwise it has nothing to show. In an
 * archived batch they read as superseded, like a job with an attempt there.
 */
export async function endedJobs(
  client: PoolClient,
  capture: Pick<CaptureSnapshotDto, 'id' | 'archived'>,
) {
  const rows = await selectEndedJobs(client, capture.id, { failed: !capture.archived })
  return rows.rows.map(({ subject_id: subjectId, revision, state, ...job }) => ({
    ...job,
    state: capture.archived ? ('superseded' as const) : state,
    subjectId,
    revision: BigInt(revision),
  }))
}

export interface InputCurrency {
  current: boolean
  blockedCode?: ProcessingBlockerDto
}

/** The Examine lead job's media is the whole batch, pinned by its own manifest. */
const BATCH_SCOPED = { available: true as const, batchScoped: true as const }
export type JobMedia = ProcessingMediaAvailability | typeof BATCH_SCOPED

export const lotSubjects = (jobs: readonly { subjectId: string | null }[]) =>
  jobs.flatMap((job) => (job.subjectId === null ? [] : [job.subjectId]))

export function jobMedia(
  scopes: ReadonlyMap<string, ProcessingMediaAvailability>,
  job: SelectedJob,
): JobMedia {
  return job.subjectId === null ? BATCH_SCOPED : processingMediaFor(scopes, job.subjectId)
}

/**
 * Whether a job's input is its latest, on a live batch with media that is ready. Media over a limit
 * keeps the lot from a new session, and leaves what this one did as it is.
 */
function inputCurrent(job: SelectedJob, capture: CaptureSnapshotDto, media: JobMedia) {
  const ready = media.available || media.blockedCode === 'media_input_capacity'
  return ready && job.currentAttemptId === job.attemptId && !capture.archived
}

/**
 * The attempts whose first turn only another handler version may run, so they never start here. It
 * reads session tables, so a read that leaves those alone (Records) doesn't ask.
 */
export async function otherVersionAttempts(client: PoolClient, jobs: readonly SelectedJob[]) {
  const queued = jobs.filter((job) => job.attemptState === 'queued').map((job) => job.attemptId)
  const rows = queued.length
    ? await selectFirstTurnsOfOtherVersion(client, queued, sessionHandlerVersion)
    : []
  return new Set(rows.map((row) => row.attemptId))
}

/** `otherVersion` is `otherVersionAttempts`, or empty for a read that never shows what blocks a job. */
export function inputCurrency(
  config: ProcessingConfig,
  job: SelectedJob,
  capture: CaptureSnapshotDto,
  media: JobMedia,
  otherVersion: ReadonlySet<string>,
): InputCurrency {
  const input = decodeSessionInput(job.inputBytes, job.inputDigest)
  // Per-proposal currentness replaces whole-input sealing for sessions (design D5).
  const current = inputCurrent(job, capture, media)
  if (!media.available) {
    return { current, blockedCode: media.blockedCode }
  }
  const otherProfile = input.profile_id !== String(config.profileId)
  const incompatibleQueued =
    job.attemptState === 'queued' && (otherProfile || otherVersion.has(job.attemptId))
  return incompatibleQueued ? { current, blockedCode: 'worker_version_conflict' } : { current }
}

export function currentJobState(
  job: SelectedJob,
  currency: Pick<InputCurrency, 'current'>,
): ProcessingStateDto {
  return currency.current ? job.state : 'superseded'
}

/**
 * Whether an open question reads as superseded: its job's input is no longer current, or a later
 * attempt replaced the one that asked it. The Processing read and the session brief share it.
 */
export function staleOpenQuestion(
  question: { state: string; attemptId: string },
  // An unclaimed job has no attempt, so every question it kept is from an earlier one.
  job: { state: ProcessingStateDto; attemptId: string | null },
) {
  return (
    question.state === 'open' &&
    (job.state === 'superseded' || question.attemptId !== job.attemptId)
  )
}

export interface EffectiveJob {
  state: ProcessingStateDto
  attemptId: string
}

/**
 * Each job's state as the Processing read shows it, with its current attempt. No state depends on
 * the profile.
 */
export async function effectiveJobStates(
  client: PoolClient,
  binding: CaptureBinding,
  capture: CaptureSnapshotDto,
) {
  const jobs = await selectedJobs(client, capture.id)
  const media = await readProcessingMediaScopes(client, binding, capture, lotSubjects(jobs))
  const states = new Map<string, EffectiveJob>()
  for (const job of jobs) {
    const current = inputCurrent(job, capture, jobMedia(media, job))
    states.set(job.id, { state: currentJobState(job, { current }), attemptId: job.attemptId })
  }
  return states
}
