import { eq } from 'drizzle-orm'
import type { PoolClient } from 'pg'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { processingLanes } from './schema.ts'

export function selectActorLanes(client: PoolClient, actorId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ attemptId: processingLanes.attemptId })
      .from(processingLanes)
      .where(eq(processingLanes.actorId, actorId)),
  )
}

export function insertLane(client: PoolClient, row: typeof processingLanes.$inferInsert) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(processingLanes).values(row).onConflictDoNothing(),
  )
}

export function lockActorLane(client: PoolClient, actorId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ attempt_id: processingLanes.attemptId })
      .from(processingLanes)
      .where(eq(processingLanes.actorId, actorId))
      .for('update'),
  )
}
