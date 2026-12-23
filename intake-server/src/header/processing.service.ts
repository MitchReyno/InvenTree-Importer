import { sessionsResumeUnavailable } from '#/agents/reads.service.ts'
import type { PoolClient } from 'pg'
import {
  MAX_HEADER_BATCH_STEPS,
  type BatchMatchDto,
  type CaptureSnapshotDto,
  type HeaderWorkDto,
  type ProcessingActivityDto,
} from '@invimport/contracts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { processingSnapshot, processingSummary } from '#/processing/read.service.ts'
import { batchFieldQuestions } from '#/processing/field-questions.service.ts'
import { unclaimedJobs } from '#/processing/jobs/job-state.service.ts'
import { captureInTransaction } from '#/capture/capture.service.ts'
import { activeSubjectJobs, countStageWork, liveLotIds, retiredLotIds } from '#/processing/steps.ts'
import { batchMatchIn } from '#/processing/match/read.service.ts'
import { readMatchWork, waitingBatches } from '#/processing/match/work.service.ts'
import { jobStages, jobOpenCounts } from '#/processing/reads.service.ts'

type BatchSteps = NonNullable<HeaderWorkDto['batch_steps']>

/** A `/7` batch's asked fields, worked out from a session-free Processing read. */
async function fieldQuestionCount(
  client: PoolClient,
  config: ProcessingConfig,
  capture: CaptureSnapshotDto,
  match: BatchMatchDto,
) {
  if (match.pipeline !== 'match') {
    return 0
  }
  const processing = await processingSnapshot(client, config, capture, { sessions: false })
  return (await batchFieldQuestions(client, config, capture, processing, match)).length
}

/** A batch's jobs waiting for a group claim, with the open questions their earlier sessions left. */
async function unclaimedSummary(client: PoolClient, batchId: string) {
  const waiting = await unclaimedJobs(client, batchId)
  if (!waiting.length) {
    return []
  }
  const open = await jobOpenCounts(
    client,
    batchId,
    waiting.map((job) => job.id),
  )
  const openByJob = new Map(open.rows.map((row) => [row.job_id, row.open_count]))
  return waiting.map((job) => ({
    subject_id: job.subjectId,
    stage: job.stage,
    state: 'unclaimed',
    open_questions: openByJob.get(job.id) ?? 0,
  }))
}

export async function processingHeaderWork(
  client: PoolClient,
  config: ProcessingConfig,
  activity: ProcessingActivityDto,
  batchId?: string,
  /** Paused batches the popover lists, counted last, within the cap. */
  pausedIds: readonly string[] = [],
): Promise<{ work: HeaderWorkDto['work']; batchSteps: BatchSteps; waitingTruncated: boolean }> {
  const work: HeaderWorkDto['work'] = []
  const batchSteps: BatchSteps = []

  const currentJobs = async (id: string) => {
    const capture = await captureInTransaction(client, config, id)
    const current = await processingSummary(client, config, capture.snapshot)
    // Jobs queued for a group claim have no attempt to list, but count as queued, as the attention
    // read counts them.
    const counted = activeSubjectJobs(
      [...current.jobs, ...(await unclaimedSummary(client, id))],
      retiredLotIds(capture.snapshot),
    )
    const live = liveLotIds(capture.snapshot)
    // Match only exists for `/7` batches; an earlier one keeps the Inventory step.
    const match = await batchMatchIn(client, config, capture.snapshot)
    batchSteps.push({
      batch_id: id,
      paused: current.paused,
      ...(capture.snapshot.archived ? { batch_archived: true as const } : {}),
      lots: live.size,
      steps: countStageWork(
        counted,
        live,
        await fieldQuestionCount(client, config, capture.snapshot, match),
      ),
      ...(match.pipeline === 'match'
        ? {
            match_work: await readMatchWork(
              client,
              id,
              {
                lots: match.lots,
                questions: match.questions,
                jobs: counted,
                liveLotIds: live,
              },
              capture.snapshot.archived,
            ),
          }
        : {}),
    })
    return current.jobs
  }

  if (batchId) {
    for (const job of await currentJobs(batchId)) {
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
  // In the order the chip picks its batch: one asking the operator, one at work, one waiting.
  const room = MAX_HEADER_BATCH_STEPS - batchSteps.length
  const active = [...new Set(remaining.map((job) => job.batch_id))].sort()
  // TODO(#1331): a batch whose only open work is a field question is never found here.
  const waiting = await waitingBatches(
    client,
    config,
    batchId,
    room + active.length + pausedIds.length + 1,
  )
  const others = new Set([
    ...waiting.asking,
    ...active,
    ...waiting.queued,
    ...[...pausedIds].sort(),
  ])
  const counted = [...others].filter((id) => id !== batchId).slice(0, room)
  for (const id of counted) {
    await currentJobs(id)
  }
  // A batch at work or paused is listed even when it isn't counted; these would show nowhere.
  // TODO(#1342): one of those with a match question is listed without it.
  const uncounted = [...waiting.asking, ...waiting.queued].filter(
    (id) => !counted.includes(id) && !active.includes(id) && !pausedIds.includes(id),
  )
  return { work, batchSteps, waitingTruncated: uncounted.length > 0 }
}
