import { and, eq, isNull, sql } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import { executeDatabaseQuery, queryDatabase } from './database.ts'
import { outbox } from './schema.ts'

export function insertOutbox(client: PoolClient, row: typeof outbox.$inferInsert) {
  return executeDatabaseQuery(queryDatabase(client).insert(outbox).values(row))
}

export function selectDeliveryConflict(pool: Pool, commandId: string) {
  return executeDatabaseQuery(
    queryDatabase(pool)
      .select({ conflictCode: outbox.conflictCode })
      .from(outbox)
      .where(eq(outbox.commandId, commandId)),
  )
}

/** Records the conflict on a delivery not yet acknowledged, counting the attempt. */
export function updateDeliveryConflict(pool: Pool, commandId: string, conflictCode: string) {
  return executeDatabaseQuery(
    queryDatabase(pool)
      .update(outbox)
      .set({
        deliveryAttempts: sql`${outbox.deliveryAttempts} + 1`,
        conflictCode,
      })
      .where(and(eq(outbox.commandId, commandId), isNull(outbox.ackedAt))),
  )
}

/** Acknowledges a delivery that has no conflict, counting the attempt. */
export function updateDeliveryAcked(pool: Pool, commandId: string) {
  return executeDatabaseQuery(
    queryDatabase(pool)
      .update(outbox)
      .set({
        deliveryAttempts: sql`${outbox.deliveryAttempts} + 1`,
        ackedAt: sql`now()`,
      })
      .where(and(eq(outbox.commandId, commandId), isNull(outbox.conflictCode))),
  )
}
