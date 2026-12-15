import { randomUUID } from 'node:crypto'

import { asc, desc, eq } from 'drizzle-orm'
import type { PoolClient } from 'pg'

import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'

import { captureCatalogueDraftIdentities, captureCatalogueDrafts } from './schema.ts'

/** The latest version of each catalogue draft, retired ones included. */
export function selectCatalogueDraftHeads(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .selectDistinctOn([captureCatalogueDrafts.draftId])
      .from(captureCatalogueDrafts)
      .where(eq(captureCatalogueDrafts.batchId, batchId))
      .orderBy(asc(captureCatalogueDrafts.draftId), desc(captureCatalogueDrafts.version)),
  )
}

export function insertCatalogueDraftIdentity(
  client: PoolClient,
  identity: typeof captureCatalogueDraftIdentities.$inferInsert,
) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(captureCatalogueDraftIdentities).values(identity),
  )
}

export function insertCatalogueDraft(
  client: PoolClient,
  draft: Omit<typeof captureCatalogueDrafts.$inferInsert, 'id'>,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(captureCatalogueDrafts)
      .values({ id: randomUUID(), ...draft }),
  )
}
