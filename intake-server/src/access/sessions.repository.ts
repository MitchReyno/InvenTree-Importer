import type { Pool, PoolClient } from 'pg'
import { and, eq, gt, isNull, lte, ne, notInArray, or } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import type { IdentityBinding } from './identities.repository.ts'
import { accessSessions, operatorIdentities, type SessionRow } from './schema.ts'

/** A session has ended when it was last used, or made, at or before these times. */
export interface SessionCutoffs {
  usedAfter: Date
  createdAfter: Date
}

export async function insertSession(client: PoolClient, row: SessionRow) {
  await executeDatabaseQuery(queryDatabase(client).insert(accessSessions).values(row))
}

export async function findSession(pool: Pool, idHash: Buffer) {
  return executeDatabaseQuery(
    queryDatabase(pool)
      .select({ session: accessSessions, identity: operatorIdentities })
      .from(accessSessions)
      .innerJoin(operatorIdentities, eq(operatorIdentities.id, accessSessions.identityId))
      .where(eq(accessSessions.idHash, idHash)),
  )
}

/** Records use, unless the session has already ended. */
export async function touchSession(
  pool: Pool,
  idHash: Buffer,
  at: Date,
  { usedAfter, createdAfter }: SessionCutoffs,
) {
  return executeDatabaseQuery(
    queryDatabase(pool)
      .update(accessSessions)
      .set({ lastUsedAt: at })
      .where(
        and(
          eq(accessSessions.idHash, idHash),
          gt(accessSessions.lastUsedAt, usedAfter),
          gt(accessSessions.createdAt, createdAfter),
        ),
      )
      .returning({ idHash: accessSessions.idHash }),
  )
}

export async function deleteSession(client: Pool | PoolClient, idHash: Buffer) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .delete(accessSessions)
      .where(eq(accessSessions.idHash, idHash))
      .returning(),
  )
}

/** Marks a refresh of exactly these tokens as sent; no row when another already has. */
export async function markRefreshStarted(
  pool: Pool,
  idHash: Buffer,
  sealedTokens: Buffer,
  startedAt: Date,
) {
  return executeDatabaseQuery(
    queryDatabase(pool)
      .update(accessSessions)
      .set({ refreshStartedAt: startedAt })
      .where(
        and(
          eq(accessSessions.idHash, idHash),
          eq(accessSessions.sealedTokens, sealedTokens),
          isNull(accessSessions.refreshStartedAt),
        ),
      )
      .returning({ idHash: accessSessions.idHash }),
  )
}

/** Stores the new pair for the refresh marked at `startedAt`; no row when the session has ended. */
export async function storeRefreshed(
  pool: Pool,
  idHash: Buffer,
  startedAt: Date,
  tokens: Pick<SessionRow, 'sealedTokens' | 'tokenExpiresAt'>,
) {
  return executeDatabaseQuery(
    queryDatabase(pool)
      .update(accessSessions)
      .set({
        sealedTokens: tokens.sealedTokens,
        tokenExpiresAt: tokens.tokenExpiresAt,
        refreshStartedAt: null,
      })
      .where(and(eq(accessSessions.idHash, idHash), eq(accessSessions.refreshStartedAt, startedAt)))
      .returning({ idHash: accessSessions.idHash }),
  )
}

/** Clears the mark of a refresh that was certainly never sent. */
export async function clearRefreshStarted(pool: Pool, idHash: Buffer, startedAt: Date) {
  await executeDatabaseQuery(
    queryDatabase(pool)
      .update(accessSessions)
      .set({ refreshStartedAt: null })
      .where(
        and(eq(accessSessions.idHash, idHash), eq(accessSessions.refreshStartedAt, startedAt)),
      ),
  )
}

/** Deletes every session that has expired, or belongs to another binding or key. */
export async function deleteUnusableSessions(
  pool: Pool,
  { usedAfter, createdAfter }: SessionCutoffs,
  keyId: Buffer,
  binding: IdentityBinding,
) {
  const db = queryDatabase(pool)
  const current = db
    .select({ id: operatorIdentities.id })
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
    )
  await executeDatabaseQuery(
    db
      .delete(accessSessions)
      .where(
        or(
          lte(accessSessions.lastUsedAt, usedAfter),
          lte(accessSessions.createdAt, createdAfter),
          ne(accessSessions.keyId, keyId),
          notInArray(accessSessions.identityId, current),
        ),
      ),
  )
}

export async function deleteAllSessions(client: PoolClient) {
  await executeDatabaseQuery(queryDatabase(client).delete(accessSessions))
}
