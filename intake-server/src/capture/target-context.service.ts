import type { Pool, PoolClient } from 'pg'
import { selectTargetContext } from '#/db/targets.repository.ts'
import { fail, type CaptureBinding } from './model.ts'

/** Fences target reads: a rotated target context makes late results unusable for this scope. */
export async function requireCurrentTargetContext(
  client: Pool | PoolClient,
  binding: CaptureBinding,
) {
  const rows = await selectTargetContext(client, binding.targetId)
  if (rows[0]?.context !== binding.targetContextId) {
    fail('target_context_changed', 409)
  }
}
