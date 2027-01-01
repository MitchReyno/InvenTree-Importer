import type { Pool, PoolClient } from 'pg'

export interface DesignatableTarget {
  profile: string
  current_context_id: string | null
  deployed: boolean
}

/** The target with any designation already recorded for it. */
export async function readDesignationTarget(pool: Pool, input: { targetId: string }) {
  return pool.query<DesignatableTarget & { deployment_id: string | null }>(
    `SELECT t.profile, t.current_context_id, g.deployment_id,
            EXISTS (SELECT 1 FROM executor_deployment d WHERE d.target_id = t.id) AS deployed
     FROM target t LEFT JOIN deployment_designation g ON g.target_id = t.id
     WHERE t.id = $1`,
    [input.targetId],
  )
}

/** Locks the target row a designation is recorded against. */
export async function lockDesignationTarget(client: PoolClient, input: { targetId: string }) {
  return client.query<DesignatableTarget & { designated: boolean }>(
    `SELECT profile, current_context_id,
              EXISTS (SELECT 1 FROM executor_deployment WHERE target_id = t.id) AS deployed,
              EXISTS (SELECT 1 FROM deployment_designation WHERE target_id = t.id) AS designated
       FROM target t WHERE id = $1 FOR UPDATE`,
    [input.targetId],
  )
}
