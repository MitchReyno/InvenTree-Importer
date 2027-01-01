import { sessionsResumeUnavailable } from '#/agents/reads.service.ts'
import type { PoolClient } from 'pg'
import {
  MAX_HEADER_BATCH_STEPS,
  type CaptureSnapshotDto,
  type HeaderWorkDto,
  type ProcessingActivityDto,
} from '@invimport/contracts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { processingSummary } from '#/processing/read.service.ts'
import {
  fieldQuestionMemory,
  type FieldQuestionMemory,
} from '#/processing/field-question-memory.ts'
import { endedJobs, unclaimedJobs } from '#/processing/jobs/job-state.service.ts'
import { captureInTransaction } from '#/capture/capture.service.ts'
import { activeSubjectJobs, countStageWork, liveLotIds, retiredLotIds } from '#/processing/steps.ts'
import { batchMatchIn } from '#/processing/match/read.service.ts'
import { readMatchWork, waitingBatches } from '#/processing/match/work.service.ts'
import { doubtfulBatches, jobStages, jobOpenCounts } from '#/processing/reads.service.ts'
import { fieldQuestionCount, type MatchedBatch } from '#/processing/open-questions.service.ts'
import { unreadableBatches, type UnreadableBatches } from '#/processing/unreadable-batches.ts'
import { fieldQuestionBatches } from './field-questions.service.ts'

type BatchSteps = HeaderWorkDto['batch_steps']

/**
 * A batch's jobs with no attempt: those waiting for a group claim, with the open questions their
 * earlier sessions left, and those whose wait ended without one, which have none open.
 */
async function unattachedSummary(client: PoolClient, capture: CaptureSnapshotDto) {
  const batchId = capture.id
  const waiting = await unclaimedJobs(client, batchId)
  const ended = (await endedJobs(client, capture)).map((job) => ({
    subject_id: job.subjectId,
    stage: job.stage,
    state: job.state,
    open_questions: 0,
  }))
  if (!waiting.length) {
    return ended
  }
  const open = await jobOpenCounts(
    client,
    batchId,
    waiting.map((job) => job.id),
  )
  const openByJob = new Map(open.rows.map((row) => [row.job_id, row.open_count]))
  return [
    ...waiting.map((job) => ({
      subject_id: job.subjectId,
      stage: job.stage,
      state: 'unclaimed',
      open_questions: openByJob.get(job.id) ?? 0,
    })),
    ...ended,
  ]
}

/**
 * The batches the header counts beside the open one, and whether one that waits is left out. A
 * match question or failed search comes first, then a batch at work, so that an optional field left
 * unanswered never hides it, then one with only a field question, one waiting and one paused.
 */
export function batchesToCount(
  room: number,
  found: {
    asking: readonly string[]
    active: readonly string[]
    /** Asking about a field. */
    fields: readonly string[]
    /** With a doubtful value this read had no room to work out. */
    unchecked: readonly string[]
    queued: readonly string[]
    paused: readonly string[]
  },
) {
  const { asking, active, fields, unchecked, queued, paused } = found
  const counted = [...new Set([...asking, ...active, ...fields, ...queued, ...paused])].slice(
    0,
    room,
  )
  // A batch at work or paused is listed even when it isn't counted; these would show nowhere.
  // TODO(#1342): one of those with a question is listed without it.
  const listed = new Set([...counted, ...active, ...paused])
  const truncated = [...asking, ...fields, ...unchecked, ...queued].some((id) => !listed.has(id))
  return { counted, truncated }
}

export async function processingHeaderWork(
  client: PoolClient,
  config: ProcessingConfig,
  activity: ProcessingActivityDto,
  batchId?: string,
  /** Paused batches the popover lists, counted last, within the cap. */
  pausedIds: readonly string[] = [],
  /** What earlier reads worked out; without one, this read works every count out itself. */
  memory: FieldQuestionMemory = fieldQuestionMemory(),
  unreadable: UnreadableBatches = unreadableBatches(),
): Promise<{
  work: HeaderWorkDto['work']
  batchSteps: BatchSteps
  waitingTruncated: boolean
  /** The open batch's records couldn't be read, so its failed and finished jobs are missing. */
  unread: boolean
}> {
  const work: HeaderWorkDto['work'] = []
  const batchSteps: BatchSteps = []

  // A batch checked for a field question may then be counted, from the same read.
  const batches = new Map<string, Promise<MatchedBatch>>()

  const readBatch = (id: string) => {
    const read =
      batches.get(id) ??
      captureInTransaction(client, config, id).then(async ({ snapshot }) => ({
        capture: snapshot,
        match: await batchMatchIn(client, snapshot),
      }))
    batches.set(id, read)
    return read
  }

  const currentJobs = async (id: string) => {
    const batch = await readBatch(id)
    const { capture, match } = batch
    const current = await processingSummary(client, config, capture)
    // A job with no attempt can't be listed, but counts in its step: as queued while it waits, as the
    // attention read counts it, and as failed when its wait ended so.
    const counted = activeSubjectJobs(
      [...current.jobs, ...(await unattachedSummary(client, capture))],
      retiredLotIds(capture),
    )
    const live = liveLotIds(capture)
    batchSteps.push({
      batch_id: id,
      paused: current.paused,
      ...(capture.archived ? { batch_archived: true as const } : {}),
      lots: live.size,
      steps: countStageWork(counted, live, await fieldQuestionCount(client, config, batch, memory)),
      match_work: await readMatchWork(
        client,
        config,
        id,
        { lots: match.lots, questions: match.questions, jobs: counted, liveLotIds: live },
        capture.archived,
      ),
    })
    return current.jobs
  }

  const openJobs = batchId
    ? await unreadable.readable(batchId, 'counts', () => currentJobs(batchId))
    : undefined
  if (batchId && openJobs) {
    for (const job of openJobs) {
      const active = activity.jobs.find((candidate) => candidate.attempt_id === job.attempt_id)
      work.push({
        kind: 'processing',
        id: job.id,
        batch_id: batchId,
        attempt_id: job.attempt_id,
        stage: job.stage,
        state: job.state,
        input_current: active?.input_current ?? null,
        blocked_code: job.blocked_code ?? null,
        ...(job.parked ? { parked: true as const } : {}),
        ...(job.session_state === 'resume_unavailable'
          ? { resume_unavailable: true as const }
          : {}),
        steps: [{ stage: job.stage, state: job.state }],
        steps_complete: false,
      })
    }
  }
  const remaining = activity.jobs.filter(
    (job) =>
      !work.some((entry) => entry.kind === 'processing' && entry.attempt_id === job.attempt_id),
  )
  const stages = remaining.length
    ? await jobStages(
        client,
        remaining.map((job) => job.job_id),
      )
    : []
  const stageById = new Map(stages.map((job) => [job.id, job.stage]))
  // An interrupted session that can't resume has failed, as the counts read it.
  const interrupted = remaining.filter((job) => job.state === 'interrupted')
  const unresumable = new Set(
    interrupted.length
      ? (
          await sessionsResumeUnavailable(
            client,
            interrupted.map((job) => job.attempt_id),
          )
        ).map((row) => row.attemptId)
      : [],
  )
  for (const job of remaining) {
    const stage = stageById.get(job.job_id)
    if (!stage) {
      throw new Error('header_job_stage_missing')
    }
    work.push({
      kind: 'processing',
      id: job.job_id,
      batch_id: job.batch_id,
      attempt_id: job.attempt_id,
      stage,
      state: job.state,
      input_current: job.input_current,
      blocked_code: job.blocked_code ?? null,
      ...(job.parked ? { parked: true as const } : {}),
      ...(unresumable.has(job.attempt_id) ? { resume_unavailable: true as const } : {}),
      steps: [{ stage, state: job.state }],
      steps_complete: false,
    })
  }
  // Counts come from each batch's current snapshot, as the attention read's do, so a few suffice.
  const room = MAX_HEADER_BATCH_STEPS - batchSteps.length
  const active = [...new Set(remaining.map((job) => job.batch_id))]
    .filter((id) => id !== batchId)
    .sort()
  const waiting = await waitingBatches(
    client,
    config,
    batchId,
    room + active.length + pausedIds.length + 1,
  )
  const ahead = new Set([...waiting.asking, ...active])
  const fields = await fieldQuestionBatches(
    client,
    config,
    (await doubtfulBatches(client, config, batchId)).filter(({ batch_id }) => !ahead.has(batch_id)),
    // One more than fits, past the paused ones the popover lists anyway, says whether more wait.
    Math.max(0, room - ahead.size) + pausedIds.length + 1,
    readBatch,
    memory,
    unreadable,
  )
  const { counted, truncated } = batchesToCount(room, {
    asking: waiting.asking,
    active,
    fields: fields.asking,
    unchecked: fields.unchecked,
    queued: waiting.queued,
    paused: pausedIds.filter((id) => id !== batchId).sort(),
  })
  // A batch at work or paused is still listed without its counts; any other would show nowhere.
  let hidden = false
  for (const id of counted) {
    const jobs = await unreadable.readable(id, 'counts', () => currentJobs(id))
    hidden ||= !jobs && !active.includes(id) && !pausedIds.includes(id)
  }
  return {
    work,
    batchSteps,
    waitingTruncated: truncated || hidden,
    unread: batchId !== undefined && !openJobs,
  }
}
