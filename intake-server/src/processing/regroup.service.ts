import { endUnclaimedStages } from './lot-work.service.ts'
import type { PoolClient } from 'pg'
import { SUCCESSOR_STAGES, supersedeJobAttempts } from './supersede.service.ts'
import {
  lockQueuedSuccessorJobs,
  selectProposalsOnObservationSet,
} from './attempts/attempt-state.repository.ts'
import { selectJobsVisible, updateCancelledJob } from './jobs/jobs.repository.ts'
import { insertRegroupedStale } from './proposal-staleness.repository.ts'

/**
 * A lot's observation set changed. Caller holds the capture lock. Research and Images attempts
 * that have not started are superseded, and identities relying on the lot's observation set become
 * stale; the next stable identity requests a Match search, which queues the lot again when it
 * settles. Running sessions keep running.
 */
export async function lotRegrouped(client: PoolClient, lotId: string) {
  // Deployments without Processing grant capture roles nothing on its tables.
  const visible = await selectJobsVisible(client)
  if (visible.rows[0]?.visible !== true) {
    return { superseded: [] as string[], stale: [] as string[] }
  }
  const jobs = await lockQueuedSuccessorJobs(client, lotId, SUCCESSOR_STAGES)
  // A successor still waiting unclaimed for a group is superseded too, under the batch lock the
  // claim takes, so no claim starts it.
  await endUnclaimedStages(client, lotId, SUCCESSOR_STAGES, 'superseded')
  for (const job of jobs) {
    await supersedeJobAttempts(client, job.id)
    await updateCancelledJob(client, 'superseded', job.id)
  }
  const relying = await selectProposalsOnObservationSet(client, lotId)
  if (relying.rows.length) {
    await insertRegroupedStale(
      client,
      relying.rows.map((row) => ({ proposalId: row.id, reason: 'lot_regrouped' as const })),
    )
  }
  return { superseded: jobs.map((job) => job.id), stale: relying.rows.map((row) => row.id) }
}
