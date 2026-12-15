import type { PoolClient } from 'pg'

import { executeDatabaseQuery, queryDatabase } from './database.ts'
import { outbox } from './schema.ts'

export function insertOutbox(client: PoolClient, row: typeof outbox.$inferInsert) {
  return executeDatabaseQuery(queryDatabase(client).insert(outbox).values(row))
}
