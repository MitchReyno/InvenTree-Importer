import type { Pool } from 'pg'
import { dispatchRunning } from '#/review/dispatches.repository.ts'
import { latestRequest } from '#/execution/record-files/record-file-requests.service.ts'

/** What an apply child was started for; neither is given by a caller without a runner. */
export interface ChildWork {
  dispatchId?: string
  requestId?: string
}

/**
 * Refuses work another runner has settled since this child was started. That runner inspects while
 * holding the writer's lock, which the child holds now, so one always sees what the other did.
 */
export async function requireStillWanted(pool: Pool, runId: string, work: ChildWork) {
  let wanted = true
  if (work.requestId) {
    const request = await latestRequest(pool, runId)
    wanted = request?.id === work.requestId && request.state === 'sending'
  } else if (work.dispatchId) {
    wanted = await dispatchRunning(pool, work.dispatchId)
  }
  if (!wanted) {
    throw new Error('apply_superseded')
  }
}
