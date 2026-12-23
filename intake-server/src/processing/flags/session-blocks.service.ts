import type { PoolClient } from 'pg'
import { selectBlockingQuestions } from '#/processing/questions/questions.repository.ts'
import { selectProblemLots } from './lot-flags.repository.ts'
import { sessionBlocks, type JobStanding } from './session-blocks.ts'

/** The batch's session blocks by lot, against its jobs as this transaction read them. */
export async function batchSessionBlocks(
  client: PoolClient,
  batchId: string,
  jobs: readonly JobStanding[],
) {
  const questions = await selectBlockingQuestions(client, batchId)
  const problems = await selectProblemLots(client, batchId)
  return sessionBlocks(
    questions.rows,
    problems.rows.map((row) => row.lot_id),
    jobs,
  )
}
