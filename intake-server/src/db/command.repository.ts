import { and, eq } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import { executeDatabaseQuery, queryDatabase } from './database.ts'
import { commands } from './schema.ts'

/** The command row, only while it keeps the given owner and target. */
export function selectOwnedCommand(
  client: PoolClient,
  commandId: string,
  owner: { actorId: string; targetId: string; targetContextId: string },
) {
  return client.query(
    `SELECT 1 FROM public.command WHERE id=$1 AND actor_id=$2 AND target_id=$3 AND target_context_id=$4`,
    [commandId, owner.actorId, owner.targetId, owner.targetContextId],
  )
}

export function insertCommand(client: PoolClient, row: typeof commands.$inferInsert) {
  return executeDatabaseQuery(queryDatabase(client).insert(commands).values(row))
}

export function selectCommand(client: PoolClient, workflowId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: commands.id })
      .from(commands)
      .where(eq(commands.workflowId, workflowId)),
  )
}

export function selectCommandById(pool: Pool, commandId: string) {
  return executeDatabaseQuery(
    queryDatabase(pool).select().from(commands).where(eq(commands.id, commandId)),
  )
}

/** A query condition: the command belongs to the given account. */
export function commandInScope(config: {
  actorId: string
  targetId: string
  targetContextId: string
}) {
  return and(
    eq(commands.actorId, config.actorId),
    eq(commands.targetId, config.targetId),
    eq(commands.targetContextId, config.targetContextId),
  )
}
