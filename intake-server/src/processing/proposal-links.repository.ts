import type { PoolClient } from 'pg'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { processingProposalLinks } from './schema.ts'

export function insertProposalLinks(
  client: PoolClient,
  rows: (typeof processingProposalLinks.$inferInsert)[],
) {
  return executeDatabaseQuery(queryDatabase(client).insert(processingProposalLinks).values(rows))
}
