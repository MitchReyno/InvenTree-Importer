import type { Pool, PoolClient } from 'pg'
import { and, desc, eq, gt, inArray, lte } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { accessLogins, type LoginRow } from './schema.ts'

/** Serialises starting a sign-in, so the number in progress stays within its cap. */
export async function lockLogins(client: PoolClient) {
  await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('access-login',0))`)
}

export async function insertLogin(client: PoolClient, row: LoginRow) {
  await executeDatabaseQuery(queryDatabase(client).insert(accessLogins).values(row))
}

export async function deleteExpiredLogins(client: PoolClient, at: Date) {
  await executeDatabaseQuery(
    queryDatabase(client).delete(accessLogins).where(lte(accessLogins.expiresAt, at)),
  )
}

/** Deletes the oldest attempts, leaving the newest `keep`. */
export async function deleteOldestLogins(client: PoolClient, keep: number) {
  const db = queryDatabase(client)
  const older = db
    .select({ stateHash: accessLogins.stateHash })
    .from(accessLogins)
    .orderBy(desc(accessLogins.createdAt), accessLogins.stateHash)
    .offset(keep)
  await executeDatabaseQuery(db.delete(accessLogins).where(inArray(accessLogins.stateHash, older)))
}

/** This browser's attempts still in progress. */
export async function findBrowserLogins(client: PoolClient, browserHash: Buffer, at: Date) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ stateHash: accessLogins.stateHash })
      .from(accessLogins)
      .where(and(eq(accessLogins.browserHash, browserHash), gt(accessLogins.expiresAt, at))),
  )
}

/** Removes and returns the attempt, so it is used once and only by the browser that started it. */
export async function takeLogin(pool: Pool, stateHash: Buffer, browserHash: Buffer, at: Date) {
  return executeDatabaseQuery(
    queryDatabase(pool)
      .delete(accessLogins)
      .where(
        and(
          eq(accessLogins.stateHash, stateHash),
          eq(accessLogins.browserHash, browserHash),
          gt(accessLogins.expiresAt, at),
        ),
      )
      .returning(),
  )
}

export async function deleteAllLogins(client: Pool | PoolClient) {
  await executeDatabaseQuery(queryDatabase(client).delete(accessLogins))
}
