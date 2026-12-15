import { and, eq, sql } from 'drizzle-orm'
import type { PoolClient } from 'pg'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { researchReceipts } from './schema.ts'

/** The attempt, command and account a receipt belongs to. */
export interface ReceiptScope {
  batchId: string
  attemptId: string
  commandId: string
  actorId: string
  targetId: string
  targetContextId: string
}

function scopeConditions(scope: ReceiptScope) {
  return and(
    eq(researchReceipts.batchId, scope.batchId),
    eq(researchReceipts.attemptId, scope.attemptId),
    eq(researchReceipts.commandId, scope.commandId),
    eq(researchReceipts.actorId, scope.actorId),
    eq(researchReceipts.targetId, scope.targetId),
    eq(researchReceipts.targetContextId, scope.targetContextId),
  )
}

/** Serialises one attempt's receipt budget. */
export function lockReceiptBudget(client: PoolClient, key: string) {
  return executeDatabaseQuery(
    queryDatabase(client).execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key},0))`),
  )
}

export function selectScopedReceipt(client: PoolClient, scope: ReceiptScope, receiptId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(researchReceipts)
      .where(and(scopeConditions(scope), eq(researchReceipts.id, receiptId))),
  )
}

export function selectReceiptByRequest(client: PoolClient, scope: ReceiptScope, requestId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(researchReceipts)
      .where(and(scopeConditions(scope), eq(researchReceipts.requestId, requestId))),
  )
}

export function selectReceiptBudget(client: PoolClient, attemptId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        count: sql<string>`count(*)::text`,
        size: sql<string>`coalesce(sum(byte_size),0)::text`,
      })
      .from(researchReceipts)
      .where(eq(researchReceipts.attemptId, attemptId)),
  )
}

export function insertReceipt(client: PoolClient, row: typeof researchReceipts.$inferInsert) {
  return executeDatabaseQuery(queryDatabase(client).insert(researchReceipts).values(row))
}
