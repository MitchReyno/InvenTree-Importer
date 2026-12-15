import { sql } from 'drizzle-orm'
import type { PoolClient } from 'pg'

import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'

/** Whether this role may read Match decisions; a deployment without Processing may not. */
export function canReadMatches(client: PoolClient) {
  return client.query<{ match: boolean }>(
    "SELECT has_table_privilege('processing_match', 'SELECT') AS match",
  )
}

/** Whether this role may read the executor's history; a deployment without one may not. */
export function canReadExecutorRuns(client: PoolClient) {
  return executeDatabaseQuery(
    queryDatabase(client).execute<{ executor: boolean }>(
      sql`SELECT has_table_privilege('executor_run', 'SELECT') AS executor`,
    ),
  )
}
