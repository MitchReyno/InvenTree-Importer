import { DEFAULT_POOL_CONNECTIONS } from '#/db/database.ts'
import { MATCH_SWEEP_CONNECTIONS } from '#/processing/match/sweep.service.ts'
import type { ManualRunnerConfig } from '#/review/runner/runner.service.ts'
import { escapeIdentifier, type Pool } from 'pg'

/** `main.ts` holds six web connections (HTTP 2, projection, health, command replies and locks) plus the Match sweep's pool. */
export const WEB_CONNECTION_LIMIT = 6 + MATCH_SWEEP_CONNECTIONS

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

/** The earlier verify-only runner and the stage writer share the development roles. */
export async function provisionStageRunnerConnections(pool: Pool, config: ManualRunnerConfig) {
  // Each Apply runner has a DBOS system pool of 3 and client pool of 2. The session
  // worker adds 3+1. Leave six more for SDK listeners and startup probes.
  await raiseConnectionLimit(pool, new URL(config.schedulerDatabaseUrl).username, 20)
  await raiseConnectionLimit(
    pool,
    new URL(config.runnerDatabaseUrl).username,
    2 * DEFAULT_POOL_CONNECTIONS,
  )
  await raiseConnectionLimit(
    pool,
    new URL(config.applyDatabaseUrl).username,
    2 * DEFAULT_POOL_CONNECTIONS,
  )
}
