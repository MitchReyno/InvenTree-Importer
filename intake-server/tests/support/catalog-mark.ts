import type { Pool } from 'pg'
import type { AgentProviderId, AgentSelectionDto } from '@invimport/contracts'

type MarkedFixture = {
  api: { pool: Pool }
  config: { actorId: string; targetId: string; targetContextId: string }
}

type ListKey = {
  provider: AgentProviderId
  authentication: AgentSelectionDto['authentication']
}

/**
 * Marks a scope's stored list as from an earlier sign-in and asks for a read, as the API role,
 * through `request_model_catalog_refresh` (migration `0043`). No route asks for the mark; the
 * worker still acts on a marked list. Returns whether the list is marked.
 */
export async function markListStale(fixture: MarkedFixture, key: ListKey) {
  const { actorId, targetId, targetContextId } = fixture.config
  const result = await fixture.api.pool.query<{ stale: boolean }>(
    'SELECT request_model_catalog_refresh($1,$2,$3,$4,$5,true) AS stale',
    [actorId, targetId, targetContextId, key.provider, key.authentication],
  )

  return result.rows[0].stale
}
