import type { PoolClient } from 'pg'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import type { CaptureBinding } from '#/capture/model.ts'
import { effectiveJobStates, type EffectiveJob } from '#/processing/jobs/job-state.service.ts'
import { selectAnyBatchJob } from '#/processing/jobs/jobs.repository.ts'
import { selectBlockingQuestions } from '#/processing/questions/questions.repository.ts'
import { selectProblemLots } from './lot-flags.repository.ts'
import { sessionBlocks, type SessionBlocks } from './session-blocks.ts'

/** The batch's session blocks by lot, whichever of its sessions raised them. */
export async function batchSessionBlocks(
  client: PoolClient,
  binding: CaptureBinding,
  capture: CaptureSnapshotDto,
): Promise<Map<string, SessionBlocks>> {
  // A manual-only deployment's role reads jobs but not flags, and has neither.
  if (!(await selectAnyBatchJob(client, capture.id)).length) {
    return new Map()
  }
  const questions = (await selectBlockingQuestions(client, capture.id)).rows
  const problems = (await selectProblemLots(client, capture.id)).rows
  return sessionBlocks(
    questions,
    problems.map((row) => row.lot_id),
    questions.length
      ? await effectiveJobStates(client, binding, capture)
      : new Map<string, EffectiveJob>(),
  )
}
