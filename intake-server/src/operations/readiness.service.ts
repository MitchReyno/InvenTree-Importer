import type { Pool } from 'pg'
import type { DevConfig } from '#/config.ts'
import { selectTargetOnContext } from '#/db/targets.repository.ts'

/** The configured target, if it is still on the configured context; on the route's pool. */
export function readTargetAuthority(
  pool: Pool,
  config: Pick<DevConfig, 'targetId' | 'targetContextId'>,
) {
  return selectTargetOnContext(pool, config.targetId, config.targetContextId)
}
