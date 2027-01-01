import type { PoolClient } from 'pg'
import { and, eq } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { operatorIdentities, type IdentityRow } from './schema.ts'

/** What makes an InvenTree user this operator, apart from the row's own ID and time. */
export type IdentityBinding = Omit<IdentityRow, 'id' | 'createdAt'>

/** The same without the user: one operator, on one InvenTree through one client. */
export type ServerBinding = Omit<IdentityBinding, 'subject'>

/** Adds the binding unless it is already there. */
export async function insertIdentity(client: PoolClient, row: IdentityRow) {
  await executeDatabaseQuery(
    queryDatabase(client).insert(operatorIdentities).values(row).onConflictDoNothing(),
  )
}

export async function findIdentity(client: PoolClient, binding: IdentityBinding) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(operatorIdentities)
      .where(
        and(
          eq(operatorIdentities.operatorId, binding.operatorId),
          eq(operatorIdentities.issuer, binding.issuer),
          eq(operatorIdentities.clientId, binding.clientId),
          eq(operatorIdentities.subject, binding.subject),
          eq(operatorIdentities.targetId, binding.targetId),
          eq(operatorIdentities.targetContextId, binding.targetContextId),
        ),
      ),
  )
}
