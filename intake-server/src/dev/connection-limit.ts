import { HTTP_CONNECTIONS, MATCH_SWEEP_CONNECTIONS } from '#/db/web-connections.ts'
import { escapeIdentifier, escapeLiteral, type Pool } from 'pg'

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

/** Creates a shared-server login with this connection limit, or gives an existing one room for it. */
export async function ensureServerLogin(
  pool: Pool,
  role: string,
  password: string,
  connections: number,
) {
  const found = await pool.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [role])
  if (found.rowCount) {
    await raiseConnectionLimit(pool, role, connections)
    return
  }
  await pool.query(
    `CREATE ROLE ${escapeIdentifier(role)} LOGIN PASSWORD ${escapeLiteral(password)} NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT ${connections}`,
  )
}
