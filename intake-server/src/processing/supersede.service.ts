import type { PoolClient } from 'pg'
import { endGroupMembership, LIVE_ATTEMPT_STATES, lotGroupOf } from './lot-groups.service.ts'
import {
  selectJobLiveAttempts,
  updateLiveAttemptsState,
} from './attempts/attempt-state.repository.ts'
import { updateJobOpenQuestions } from './questions/questions.repository.ts'
import { updateMembershipsReleased } from './attempts/attempt-lots.repository.ts'
import { MembershipEnd } from './model.ts'

/** The per-lot sessions a stable identity starts, in parallel. Inventory waits for both. */
export const SUCCESSOR_STAGES = ['research', 'images'] as const

/**
 * Caller holds the actor lane and selected job lock before invalidating attempts/questions.
 *
 * A lot a group's attempt holds beside other active lots leaves only its membership (`why`, a
 * release unless the caller says otherwise) and the group goes on; any other live attempt holding
 * the job, a one-lot group's included, is superseded as before.
 */
export async function supersedeJobAttempts(
  client: PoolClient,
  jobId: string,
  why: MembershipEnd = 'released',
) {
  // Live attempts holding the job, and any lot group still naming it as an active member, even
  // one whose session finished: a finished group resumes for its other lots' input.
  const held = await selectJobLiveAttempts(client, jobId, LIVE_ATTEMPT_STATES)
  const whole: string[] = []
  for (const { attempt_id: attemptId, live } of held.rows) {
    const group = await lotGroupOf(client, attemptId)
    const peers = group ? (await endGroupMembership(client, group, jobId, why)).peers : false
    if (peers || !live) {
      continue
    }
    whole.push(attemptId)
  }
  if (whole.length) {
    await updateLiveAttemptsState(client, 'superseded', whole, LIVE_ATTEMPT_STATES)
    // Its lots' parts in it end with it; a one-lot group's lot was told nothing it didn't make.
    await updateMembershipsReleased(client, whole, 'released')
  }
  await updateJobOpenQuestions(client, 'superseded', jobId)
  // Logical supersession does not prove that a held worker command ended.
}
