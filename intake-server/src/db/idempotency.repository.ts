import { and, eq, sql } from 'drizzle-orm'
import type { PoolClient } from 'pg'
import { executeDatabaseQuery, queryDatabase } from './database.ts'
import { idempotencyRecords } from './schema.ts'

/** Serialises one logical command scope, even while its key has no row to lock. */
export function lockIdempotencyScope(client: PoolClient, identity: string) {
  return executeDatabaseQuery(
    queryDatabase(client).execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${identity}, 0))`,
    ),
  )
}

export function selectIdempotencyRecord(
  client: PoolClient,
  scope: { actorId: string; action: string; resourceKey: string; key: string },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        semanticBytes: idempotencyRecords.semanticBytes,
        semanticDigest: idempotencyRecords.semanticDigest,
        responseBytes: idempotencyRecords.responseBytes,
      })
      .from(idempotencyRecords)
      .where(
        and(
          eq(idempotencyRecords.actorId, scope.actorId),
          eq(idempotencyRecords.action, scope.action),
          eq(idempotencyRecords.resourceKey, scope.resourceKey),
          eq(idempotencyRecords.key, scope.key),
        ),
      ),
  )
}

export function insertIdempotencyRecord(
  client: PoolClient,
  row: typeof idempotencyRecords.$inferInsert,
) {
  return executeDatabaseQuery(queryDatabase(client).insert(idempotencyRecords).values(row))
}
