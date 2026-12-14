import type { Pool, PoolClient } from 'pg'

export async function lockMigrations(client: PoolClient) {
  return client.query("SELECT pg_advisory_xact_lock(hashtextextended('bench-intake-migrations',0))")
}

export async function createMigrationLedger(client: PoolClient) {
  return client.query(
    'CREATE TABLE IF NOT EXISTS schema_migration (name text PRIMARY KEY, sha256 text NOT NULL)',
  )
}

export async function readMigrationDigest(client: PoolClient, name: string) {
  return client.query<{ sha256: string }>('SELECT sha256 FROM schema_migration WHERE name=$1', [
    name,
  ])
}

/** Runs one migration file's SQL. */
export async function runMigration(client: PoolClient, sql: string) {
  return client.query(sql)
}

export async function recordMigration(client: PoolClient, name: string, digest: string) {
  return client.query('INSERT INTO schema_migration VALUES ($1,$2)', [name, digest])
}

export async function readAppliedMigrations(connection: Pool | PoolClient) {
  return connection.query<{ name: string; sha256: string }>(
    'SELECT name,sha256 FROM public.schema_migration ORDER BY name',
  )
}
