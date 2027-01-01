import { MATCH_SWEEP_CONNECTIONS } from '#/processing/match/sweep.service.ts'
import { HTTP_CONNECTIONS } from '#/db/database.ts'
import { escapeIdentifier, type Pool } from 'pg'

/** `main.ts` holds its HTTP pool, one each for projection, health, command replies and locks, and the Match sweep's pool. */
export const WEB_CONNECTION_LIMIT = HTTP_CONNECTIONS + 4 + MATCH_SWEEP_CONNECTIONS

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
