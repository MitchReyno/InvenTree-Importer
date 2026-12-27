import type { PoolClient } from 'pg'
import type { SessionStateDto } from '@invimport/contracts'
import { appendEvent } from '#/db/authority.ts'
import type { EventKind } from '#/live/topics.ts'
import { batchStream } from '#/capture/reads.service.ts'
import { attemptJobId } from '#/processing/reads.service.ts'
import { LIVE_ATTEMPT_STATES, lotGroupOf } from '#/processing/lot-groups.service.ts'
import { lockProcessingAttempt, transitionAttempt } from '#/processing/state.service.ts'
import { groupLive, lockGroupJobs, retainHeldLotWaits } from './group/group-turn.service.ts'
import { updateSessionState } from './sessions.repository.ts'

type AttemptState = Parameters<typeof transitionAttempt>[3]
const attemptStateFor: Record<SessionStateDto, AttemptState> = {
  queued: 'queued',
  running: 'running',
  waiting_input: 'waiting_for_user',
  finished: 'ready',
  cancelling: 'running',
  cancelled: 'cancelled',
  interrupted: 'interrupted',
  failed: 'failed',
  waiting_for_login: 'waiting_for_login',
  waiting_for_capacity: 'waiting_for_capacity',
  resume_unavailable: 'interrupted',
}

/**
 * Same lock order as the tool handlers (job, attempt, then session row). With `expected`, the
 * change applies only from those states, so concurrent claims cannot both win.
 */
export async function setSessionState(
  client: PoolClient,
  attemptId: string,
  jobId: string,
  requested: SessionStateDto,
  expected?: SessionStateDto[],
  { countTurn = false }: { countTurn?: boolean } = {},
): Promise<SessionStateDto | false> {
  // A lot group's session is named by its lineage, not a job: its attempt's own job anchors it.
  const anchor = await attemptJobId(client, attemptId)
  // A lot group's jobs, all of which follow its attempt, are locked first, as tool calls lock them.
  await lockGroupJobs(client, attemptId)
  const { job, attempt } = await lockProcessingAttempt(
    client,
    anchor.rows[0]?.job_id ?? jobId,
    attemptId,
  )
  // Processing owns cancellation: a cancelled or superseded attempt is never revived.
  // A replaced attempt (no longer the job's current one) is treated the same way; a lot group's
  // attempt is replaced once none of its lots names it.
  const group = await lotGroupOf(client, attemptId)
  const replaced = group
    ? !(await groupLive(client, attemptId))
    : job.current_attempt_id !== attempt.id
  const cancelled = attempt.state === 'cancelled' || attempt.state === 'superseded' || replaced
  const state: SessionStateDto = cancelled ? 'cancelled' : requested
  const updated = await updateSessionState(
    client,
    state,
    state === 'queued',
    countTurn && !cancelled,
    attemptId,
    expected,
  )
  if (!updated.length) {
    return false
  }
  if (group && replaced && LIVE_ATTEMPT_STATES.some((live) => live === attempt.state)) {
    await transitionAttempt(client, job, attempt, 'cancelled')
  }
  if (!cancelled) {
    await transitionAttempt(client, job, attempt, attemptStateFor[state])
    if (group && state === 'finished') {
      await retainHeldLotWaits(client, attemptId)
    }
  }
  return state
}

/** The hint a session transition publishes, last in its transaction. */
export type SessionHint = Extract<EventKind, 'processing_changed' | 'session_changed'>

export async function publish(client: PoolClient, batchId: string, kind: SessionHint) {
  const batches = await batchStream(client, batchId)
  await appendEvent(client, batches[0].streamId, kind, { batch_id: batchId })
}

/**
 * Processing's hint unless only the session moved: a request settled as `cancelled` because the
 * attempt was already cancelled or replaced leaves the attempt and job as they were.
 */
export function transitionHint(
  requested: SessionStateDto,
  settled: SessionStateDto | false,
): SessionHint {
  const onlySessionMoved = settled === 'cancelled' && requested !== 'cancelled'
  return onlySessionMoved ? 'session_changed' : 'processing_changed'
}
