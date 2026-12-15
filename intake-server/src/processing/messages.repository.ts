import { and, eq } from 'drizzle-orm'
import type { PoolClient } from 'pg'

import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'

import { processingMessages } from './schema.ts'

export function insertSessionMessage(
  client: PoolClient,
  row: typeof processingMessages.$inferInsert,
) {
  return executeDatabaseQuery(queryDatabase(client).insert(processingMessages).values(row))
}

export function selectMessage(client: PoolClient, attemptId: string, sequence: bigint) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        envelopeBytes: processingMessages.envelopeBytes,
        envelopeDigest: processingMessages.envelopeDigest,
      })
      .from(processingMessages)
      .where(
        and(eq(processingMessages.attemptId, attemptId), eq(processingMessages.sequence, sequence)),
      ),
  )
}
