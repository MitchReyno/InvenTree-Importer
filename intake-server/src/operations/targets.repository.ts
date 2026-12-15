import type { Pool, PoolClient } from 'pg'

import type { DevConfig } from '#/config.ts'

/** The configured target, if it is still on the configured context. */
export async function readTargetAuthority(
  pool: Pool,
  config: Pick<DevConfig, 'targetId' | 'targetContextId'>,
) {
  return pool.query('SELECT id FROM public.target WHERE id=$1 AND current_context_id=$2', [
    config.targetId,
    config.targetContextId,
  ])
}

export async function markTargetDesignated(client: PoolClient, input: { targetId: string }) {
  return client.query(`UPDATE target SET profile = 'designated-inventree' WHERE id = $1`, [
    input.targetId,
  ])
}

export async function readTargetContext(pool: Pool, deployment: { target_id: string }) {
  return pool.query<{ current_context_id: string | null }>(
    'SELECT current_context_id FROM target WHERE id=$1',
    [deployment.target_id],
  )
}
