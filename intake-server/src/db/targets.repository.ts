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

export function insertOperator(
  client: PoolClient,
  operator: { id: string; identityKind: string; subjectKey: string },
) {
  return client.query('INSERT INTO operator(id, identity_kind, subject_key) VALUES ($1, $2, $3)', [
    operator.id,
    operator.identityKind,
    operator.subjectKey,
  ])
}

/** The context it names is checked at commit, so add that in the same transaction. */
export function insertTarget(
  client: PoolClient,
  target: { id: string; contextId: string; profile: string },
) {
  return client.query('INSERT INTO target(id, current_context_id, profile) VALUES ($1, $2, $3)', [
    target.id,
    target.contextId,
    target.profile,
  ])
}

export function insertTargetContext(
  client: PoolClient,
  context: { id: string; targetId: string; generation: number; digest: Buffer },
) {
  return client.query(
    `INSERT INTO target_context(id, target_id, generation, context_digest)
     VALUES ($1, $2, $3, $4)`,
    [context.id, context.targetId, context.generation, context.digest],
  )
}
