import type { PoolClient } from 'pg'
import type { MatchStage } from '#/processing/match-outcome.ts'
import { lockStageJob } from './stage-work.repository.ts'

export interface StageJob {
  grouped: boolean
  jobId: string
  attemptId: string
  attemptState: string
  inputBytes: Buffer
  inputDigest: Buffer
  turnCount: string | null
}

export async function stageJob(
  client: PoolClient,
  batchId: string,
  lotId: string,
  stage: MatchStage,
) {
  const rows = await lockStageJob(client, batchId, lotId, stage)
  const row = rows.rows[0]
  if (!row) {
    return undefined
  }
  if (!row.attempt_id || !row.manifest_bytes || !row.manifest_digest) {
    return { state: row.job_state }
  }
  const work = {
    grouped: row.grouped,
    jobId: row.job_id,
    attemptId: row.attempt_id,
    attemptState: row.attempt_state,
    inputBytes: row.manifest_bytes,
    inputDigest: row.manifest_digest,
    turnCount: row.turn_count,
  } satisfies StageJob
  return { state: row.job_state, work }
}
