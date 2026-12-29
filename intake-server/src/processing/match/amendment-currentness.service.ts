import type { PoolClient } from 'pg'
import { notCurrent } from '#/processing/identity-basis.service.ts'
import { selectReliesOnMovedOutcome } from './match.repository.ts'

/** Those of these amendments that no longer hold, in their order. */
export async function staleAmendments(client: PoolClient, amendments: readonly string[] = []) {
  if (!amendments.length) {
    return []
  }
  const stale = await notCurrent(client, amendments)
  for (const id of amendments) {
    const moved = await selectReliesOnMovedOutcome(client, [id])
    if (moved.rows[0]?.moved) {
      stale.add(id)
    }
  }
  return amendments.filter((id) => stale.has(id))
}
