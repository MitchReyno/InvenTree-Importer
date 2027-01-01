import type { PoolClient } from 'pg'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { processingMessages } from './schema.ts'

export function insertSessionMessage(
  client: PoolClient,
  row: typeof processingMessages.$inferInsert,
) {
  return executeDatabaseQuery(queryDatabase(client).insert(processingMessages).values(row))
}
