import { interruptedCannotResume } from '@invimport/contracts'
import { crashedStop } from '#/agents/session/continuation.ts'
import { crashLimitSql } from '#/agents/session/crash-limit.ts'
import { CRASH_LIMITED } from '#/api/read-level.ts'
import { inArray, sql } from 'drizzle-orm'
import { agentSessions } from '#/agents/schema.ts'
import type { PoolClient } from 'pg'
import {
  MAX_HEADER_BATCH_STEPS,
  type HeaderWorkDto,
  type ProcessingActivityDto,
} from '@invimport/contracts'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import type { ProcessingConfig } from '#/processing/attempts.ts'
import { processingSummary } from '#/processing/read.ts'
import { processingJobs } from '#/processing/schema.ts'
import { unclaimedJobs } from '#/processing/job-state.ts'
import { captureInTransaction } from '#/capture/repository.ts'
import { activeSubjectJobs, countStageWork, liveLotIds, retiredLotIds } from '#/processing/steps.ts'
import { batchMatchIn } from '#/processing/match/read.ts'
import { readMatchWork } from '#/processing/match/work.ts'

type BatchSteps = NonNullable<HeaderWorkDto['batch_steps']>

/**
 * A work item's flags for its session's standing, only when the job itself is interrupted: a lot
 * cancelled out of a group keeps the attempt, not the session's standing.
 */
function interruptedFlags(state: string, cannotResume: boolean, crashLimited: boolean) {
  if (state !== 'interrupted') {
    return {}
  }
  return {
    ...(cannotResume ? { resume_unavailable: true as const } : {}),
    ...(crashLimited ? { [CRASH_LIMITED]: true as const } : {}),
  }
}

/** A batch's jobs waiting for a group claim, with the open questions their earlier sessions left. */
async function unclaimedSummary(client: PoolClient, batchId: string) {
  const waiting = await unclaimedJobs(client, batchId)
  if (!waiting.length) {
    return []
  }
  const open = await client.query<{ job_id: string; open_count: number }>(
    `SELECT job_id, COUNT(*)::int AS open_count FROM public.processing_question
     WHERE batch_id=$1 AND state='open' AND job_id = ANY($2::uuid[]) GROUP BY job_id`,
    [batchId, waiting.map((job) => job.id)],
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
  /** Paused batches the popover lists, counted after those with active work, within the cap. */
  pausedIds: readonly string[] = [],
): Promise<{ work: HeaderWorkDto['work']; batchSteps: BatchSteps }> {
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
      lots: live.size,
      steps: countStageWork(counted, live),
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
        occupies_lane: active?.occupies_lane ?? false,
        blocked_code: job.blocked_code ?? null,
        ...(job.parked ? { parked: true as const } : {}),
        ...interruptedFlags(
          job.state,
          interruptedCannotResume(job.session_state, job.continuation),
          !!job.continuation,
        ),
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
    ? await executeDatabaseQuery(
        queryDatabase(client)
          .select({ id: processingJobs.id, stage: processingJobs.stage })
          .from(processingJobs)
          .where(
            inArray(
              processingJobs.id,
              remaining.map((job) => job.job_id),
            ),
          ),
      )
    : []
  const stageById = new Map(stages.map((job) => [job.id, job.stage]))
  // An interrupted session that can't resume, or that only Start fresh continues after its crash
  // limit, has failed, as the counts read it (`interruptedCannotResume`).
  const interrupted = remaining.filter((job) => job.state === 'interrupted')
  const sessions = interrupted.length
    ? await executeDatabaseQuery(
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
              interrupted.map((job) => job.attempt_id),
            ),
          ),
      )
    : []
  const unresumable = new Set(
    sessions
      .filter((row) => interruptedCannotResume(row.state, crashedStop(row.state, row.crashLimited)))
      .map((row) => row.attemptId),
  )
  const crashLimited = new Set(
    sessions.filter((row) => crashedStop(row.state, row.crashLimited)).map((row) => row.attemptId),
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
      occupies_lane: job.occupies_lane,
      blocked_code: job.blocked_code ?? null,
      ...(job.parked ? { parked: true as const } : {}),
      ...interruptedFlags(
        job.state,
        unresumable.has(job.attempt_id),
        crashLimited.has(job.attempt_id),
      ),
      steps: [{ stage, state: job.state }],
      steps_complete: false,
    })
  }
  // Counts come from each batch's current snapshot, as the attention read's do, so a few suffice.
  // TODO(#553): a batch whose only work is Match, with its held jobs unclaimed, is never found here.
  const active = [...new Set(remaining.map((job) => job.batch_id))].sort()
  const others = [...new Set([...active, ...[...pausedIds].sort()])].filter((id) => id !== batchId)
  for (const id of others.slice(0, MAX_HEADER_BATCH_STEPS - batchSteps.length)) {
    await currentJobs(id)
  }
  return { work, batchSteps }
}
