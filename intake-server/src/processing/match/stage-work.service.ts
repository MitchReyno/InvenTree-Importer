import type { PoolClient } from 'pg'
import type { MatchIdentityDto } from '@invimport/contracts'
import type { MatchStage } from '#/processing/match-outcome.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { pinsOf } from './identity.service.ts'
import { selectSearchedAmendments } from './searches.repository.ts'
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

/**
 * Whether the stage's current work was sealed with nothing of what the lot is but the identity it
 * has now: each proposal it is pinned to is one of the identity's, or an amendment to it dropped
 * since. That stops no work here: the search that drops it starts again what it must.
 */
export async function workRestsOn(
  client: PoolClient,
  batchId: string,
  lotId: string,
  stage: MatchStage,
  identity: MatchIdentityDto,
) {
  const entry = await stageJob(client, batchId, lotId, stage)
  if (!entry?.work) {
    return false
  }
  const { pinned_proposal_ids: sealed } = decodeSessionInput(
    entry.work.inputBytes,
    entry.work.inputDigest,
  )
  const amended = await selectSearchedAmendments(client, [lotId])
  const pins = [...pinsOf(identity), ...amended.rows.map(({ id }) => id)]
  return sealed.every((id) => pins.includes(id))
}
