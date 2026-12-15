import { and, eq, isNotNull } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'

import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'

import { processingDependencies, processingLanes } from './schema.ts'

export function selectHeldLaneAttempts(client: PoolClient, actorId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ attemptId: processingLanes.attemptId })
      .from(processingLanes)
      .where(and(eq(processingLanes.actorId, actorId), isNotNull(processingLanes.attemptId))),
  )
}

export function selectAttemptDependencies(client: PoolClient, attemptId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ dependencyAttemptId: processingDependencies.dependencyAttemptId })
      .from(processingDependencies)
      .where(eq(processingDependencies.attemptId, attemptId))
      .orderBy(processingDependencies.dependencyAttemptId),
  )
}

export function insertDependency(
  client: PoolClient,
  row: typeof processingDependencies.$inferInsert,
) {
  return executeDatabaseQuery(queryDatabase(client).insert(processingDependencies).values(row))
}

export function selectDependenciesUpTo(
  client: PoolClient,
  attemptId: string,
  manifestDependenciesLength: number,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ attemptId: processingDependencies.dependencyAttemptId })
      .from(processingDependencies)
      .where(eq(processingDependencies.attemptId, attemptId))
      .orderBy(processingDependencies.dependencyAttemptId)
      .limit(manifestDependenciesLength),
  )
}

export function selectLaneHeldByAttempt(
  pool: Pool,
  configActorId: string,
  commandPayloadAttemptId: string,
) {
  return pool.query<{ attempt_id: string }>(
    'SELECT attempt_id FROM public.processing_lane WHERE actor_id=$1 AND attempt_id=$2',
    [configActorId, commandPayloadAttemptId],
  )
}

export function selectActorLanes(client: PoolClient, actorId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ attemptId: processingLanes.attemptId })
      .from(processingLanes)
      .where(eq(processingLanes.actorId, actorId)),
  )
}

export function selectAttemptHoldingLane(client: PoolClient, actorId: string, attemptId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ attemptId: processingLanes.attemptId })
      .from(processingLanes)
      .where(and(eq(processingLanes.actorId, actorId), eq(processingLanes.attemptId, attemptId))),
  )
}

export function updateLaneAttempt(client: PoolClient, attemptId: string, actorId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(processingLanes)
      .set({ attemptId: attemptId })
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

export function updateLaneReleased(client: PoolClient, attemptId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(processingLanes)
      .set({ attemptId: null })
      .where(eq(processingLanes.attemptId, attemptId)),
  )
}
