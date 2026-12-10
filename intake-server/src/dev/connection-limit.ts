import { escapeIdentifier, type Pool } from 'pg'
import { DEFAULT_POOL_CONNECTIONS } from '#/db/database.ts'
import { RAW_OUTPUT_CONNECTIONS } from '#/agents/raw-output-storage.ts'

/** The session worker's turns' pool, and the connection it keeps apart for raw output. */
export const PROCESSING_CONNECTION_LIMIT = DEFAULT_POOL_CONNECTIONS + RAW_OUTPUT_CONNECTIONS

/** Raises a role's connection limit to `minimum`; one already higher, or unlimited, is kept. */
export async function raiseConnectionLimit(pool: Pool, role: string, minimum: number) {
  const current = await pool.query<{ limit: number }>(
    'SELECT rolconnlimit AS limit FROM pg_roles WHERE rolname = $1',
    [role],
  )
  const limit = current.rows[0]?.limit
  if (limit === undefined || limit === -1 || limit >= minimum) {
    return
  }
  await pool.query(`ALTER ROLE ${escapeIdentifier(role)} CONNECTION LIMIT ${minimum}`)
}
