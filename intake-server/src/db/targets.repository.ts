import { eq } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import { executeDatabaseQuery, queryDatabase } from './database.ts'
import type { Statements } from './statements.ts'
import { targets } from './schema.ts'

/** The target's current context, which fences reads made for an older one. */
export function selectTargetContext(client: Pool | PoolClient, targetId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ context: targets.currentContextId })
      .from(targets)
      .where(eq(targets.id, targetId)),
  )
}

export function lockTarget(client: PoolClient, targetId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: targets.id })
      .from(targets)
      .where(eq(targets.id, targetId))
      .for('update'),
  )
}

export function lockTargetRevision(client: PoolClient, targetId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ revision: targets.revision })
      .from(targets)
      .where(eq(targets.id, targetId))
      .for('update'),
  )
}

export function lockTargetContext(client: PoolClient, targetId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: targets.id, currentContextId: targets.currentContextId })
      .from(targets)
      .where(eq(targets.id, targetId))
      .for('update'),
  )
}

/** The target, if it is still on the given context. */
export function selectTargetOnContext(db: Statements, targetId: string, contextId: string) {
  return db.query('SELECT id FROM public.target WHERE id=$1 AND current_context_id=$2', [
    targetId,
    contextId,
  ])
}

export function updateTargetProfile(client: PoolClient, targetId: string, profile: string) {
  return client.query(`UPDATE target SET profile = $2 WHERE id = $1`, [targetId, profile])
}

export function selectCurrentContext(pool: Pool, targetId: string) {
  return pool.query<{ current_context_id: string | null }>(
    'SELECT current_context_id FROM target WHERE id=$1',
    [targetId],
  )
}
