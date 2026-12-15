import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import type { AgentSettingsDto, CaptureSnapshotDto, SealedMatchDto } from '@invimport/contracts'
import { createAttempt, type ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { supersedeJobAttempts } from '#/processing/supersede.service.ts'
import { MAX_JOBS_PER_BATCH } from '#/processing/limits.ts'
import { fail, mediaProfileId, type Stage } from '#/processing/model.ts'
import { requireLotJob } from '#/processing/state.service.ts'
import type { LockedMediaInputs } from '#/media/locked-inputs.service.ts'
import { isSessionProfile } from '#/processing/sessions/session-policy.ts'
import type { SessionInputVersion } from '#/processing/stage-policy.service.ts'
import { instructNewSession } from '#/agents/instructions.service.ts'
import { queueLotWork } from '#/processing/lot-work.service.ts'
import {
  insertLeadJob,
  lockLotStageJob,
  selectBatchJobPairs,
  updateJobContinuationAttempt,
} from './jobs.repository.ts'
import { selectAttemptNumberAndInput } from '#/processing/attempts/attempts.repository.ts'
import { LOT_GROUP_STAGES, LotGroupStage } from '#/processing/model.ts'

export { supersedeJobAttempts } from '#/processing/supersede.service.ts'

export async function queueJob(
  client: PoolClient,
  config: ProcessingConfig,
  snapshot: CaptureSnapshotDto,
  subjectId: string,
  stage: Stage,
  dependencies: string[],
  media: LockedMediaInputs,
  pinnedProposalIds: readonly string[] = [],
  /** agent_writer reads Agent settings without the row lock it has no privilege for. */
  {
    lockSettings = true,
    settings,
    inputVersion,
    match,
    ungrouped = false,
  }: {
    lockSettings?: boolean
    /** Settings already read in this transaction, so several attempts seal the same read. */
    settings?: AgentSettingsDto
    /** A session attempt's input version: the batch's lead's, or the configuration's. */
    inputVersion?: SessionInputVersion
    /** A `/7` lot's Match outcome and stage mode; the stage's full mode when omitted. */
    match?: SealedMatchDto
    /**
     * Seals a `/7` lot attempt at once, outside any lot group, as retained `/7` lot inputs from
     * before groups were; only tests ask for it, to seal a given outcome and mode.
     */
    ungrouped?: boolean
  } = {},
) {
  const jobs = await lockLotStageJob(client, snapshot.id, subjectId, stage)
  const priorJob = jobs[0] ? requireLotJob(jobs[0]) : undefined
  const job = priorJob ?? { id: randomUUID(), subject_id: subjectId, stage }
  // A `/7` Research or Images lot waits unclaimed for a lot group, keeping its step text as saved
  // now; its input is sealed at claim.
  if (
    !ungrouped &&
    inputVersion === 'bench-intake-input/7' &&
    isLotGroupStage(stage) &&
    isSessionProfile(config.profileId ?? mediaProfileId)
  ) {
    await queueLotWork(client, config, snapshot.id, job, {
      requeue: priorJob !== undefined,
      step: { settings, lockSettings },
    })
    return { jobId: job.id, attemptId: null }
  }
  let parentInputId: string | null = null
  let attemptNumber = '1'

  if (priorJob) {
    await supersedeJobAttempts(client, job.id)
    const attempts = await selectAttemptNumberAndInput(
      client,
      priorJob.current_attempt_id ?? fail('job_unclaimed', 409),
    )
    const priorAttempt = attempts[0]
    parentInputId = priorAttempt.inputId
    attemptNumber = (priorAttempt.number + 1n).toString()
  }

  const attempt = await createAttempt(
    client,
    config,
    snapshot,
    job,
    attemptNumber,
    dependencies,
    media,
    parentInputId,
    null,
    pinnedProposalIds,
    { lockSettings, settings, inputVersion, match },
  )
  if (priorJob) {
    await updateJobContinuationAttempt(client, attempt.attemptId, 'queued', job.id)
  } else {
    await insertLeadJob(client, {
      id: job.id,
      batchId: snapshot.id,
      subjectId,
      stage,
      currentAttemptId: attempt.attemptId,
      state: 'queued',
    })
  }
  // A session for a new or restarted job starts with the saved batch instructions.
  if (isSessionProfile(config.profileId ?? mediaProfileId)) {
    await instructNewSession(
      client,
      config,
      snapshot.id,
      job.id,
      priorJob ? attempt.attemptId : undefined,
    )
  }

  return { jobId: job.id, attemptId: attempt.attemptId as string | null }
}

function isLotGroupStage(stage: Stage): stage is LotGroupStage {
  return (LOT_GROUP_STAGES as readonly string[]).includes(stage)
}

export async function checkJobCapacity(
  client: PoolClient,
  batchId: string,
  subjectIds: string[],
  stages: Stage[],
) {
  await checkJobPairCapacity(
    client,
    batchId,
    subjectIds.flatMap((subjectId) => stages.map((stage) => ({ subjectId, stage }))),
  )
}

/** Refuses when queueing every one of these subject stages would pass the batch's job limit. */
export async function checkJobPairCapacity(
  client: PoolClient,
  batchId: string,
  pairs: readonly { subjectId: string; stage: Stage }[],
) {
  const jobs = await selectBatchJobPairs(client, batchId)
  if (jobsAfter(jobs, pairs) > MAX_JOBS_PER_BATCH) {
    fail('processing_capacity')
  }
}

/** How many jobs a batch holds once every one of these subject stages has one. */
export function jobsAfter(
  jobs: readonly { subjectId: string | null; stage: string }[],
  pairs: readonly { subjectId: string; stage: Stage }[],
) {
  const existing = new Set(jobs.map((job) => `${job.subjectId}:${job.stage}`))
  const fresh = new Set(
    pairs.map((pair) => `${pair.subjectId}:${pair.stage}`).filter((key) => !existing.has(key)),
  )
  return jobs.length + fresh.size
}
