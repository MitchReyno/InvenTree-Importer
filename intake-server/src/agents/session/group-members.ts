import type { PoolClient } from 'pg'

import type { SessionGroupLotDto } from '@invimport/contracts'

import { fail } from '#/processing/model.ts'
import { lotGroupMembers } from '#/processing/reads.service.ts'

/** A lot of a lot group's session, as the inbox's `readsLot` and the group wake read it. */
export interface GroupMember {
  jobId: string
  lotId: string
  /** The lot job's state now. */
  state: SessionGroupLotDto['state']
  membership: SessionGroupLotDto['membership']
  /** Match holds the active lot, so the session reads none of its items until Match clears it. */
  held: boolean
  /** The lot's job still names this attempt as its current one. */
  current: boolean
}

/**
 * The lots each lot group's attempt serves, its anchor lot first and the rest in the order they
 * joined. Attempts that aren't lot groups have no entry.
 */
export async function groupMembers(client: PoolClient, attemptIds: readonly string[]) {
  const members = new Map<string, GroupMember[]>()
  if (attemptIds.length === 0) {
    return members
  }

  const rows = await lotGroupMembers(client, attemptIds)

  for (const row of rows) {
    // A group serves lot jobs only; a membership without a lot breaks the group's binding.
    if (row.lotId === null) {
      fail('agent_session_binding_invalid', 503)
    }
    const member: GroupMember = {
      jobId: row.jobId,
      lotId: row.lotId,
      state: row.state,
      membership: row.membership,
      held: row.held,
      current: row.current,
    }
    members.set(row.attemptId, [...(members.get(row.attemptId) ?? []), member])
  }
  return members
}
