import type { PoolClient } from 'pg'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { selectJobsWithSessionHistory } from '#/processing/jobs/jobs.repository.ts'

/** The jobs of this batch whose session history the history route would serve now. */
export async function jobsWithSessionHistory(
  client: PoolClient,
  config: ProcessingConfig,
  batchId: string,
  jobIds: readonly string[],
) {
  if (!jobIds.length) {
    return new Set<string>()
  }
  const rows = await selectJobsWithSessionHistory(
    client,
    jobIds,
    batchId,
    config.actorId,
    config.targetId,
    config.targetContextId,
  )
  return new Set(rows.rows.map((row) => row.id))
}
