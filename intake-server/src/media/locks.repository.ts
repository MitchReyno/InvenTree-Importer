import { sql } from 'drizzle-orm'
import type { PoolClient } from 'pg'

import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'

export interface TransactionIdentity {
  transaction_id: string
  backend_pid: number
}

export function selectTransactionIdentity(client: PoolClient) {
  return client.query<TransactionIdentity>(
    `SELECT pg_catalog.pg_current_xact_id()::text AS transaction_id,
            pg_catalog.pg_backend_pid() AS backend_pid`,
  )
}

/** How many of the given advisory lock coordinates this backend holds. */
export function selectHeldAdvisoryLockCount(
  client: PoolClient,
  classIds: string[],
  objectIds: string[],
) {
  return client.query<{ held: string }>(
    `SELECT count(*)::text AS held
     FROM unnest($1::oid[],$2::oid[]) expected(class_id,object_id)
     JOIN pg_catalog.pg_locks held ON held.locktype='advisory'
       AND held.pid=pg_catalog.pg_backend_pid() AND held.granted
       AND held.classid=expected.class_id AND held.objid=expected.object_id AND held.objsubid=1`,
    [classIds, objectIds],
  )
}

export function selectHeldAdvisoryLock(client: PoolClient, classId: string, objectId: string) {
  return client.query(
    `SELECT 1 FROM pg_catalog.pg_locks
     WHERE locktype='advisory' AND pid=pg_catalog.pg_backend_pid() AND granted
       AND classid=$1::oid AND objid=$2::oid AND objsubid=1`,
    [classId, objectId],
  )
}

/** A per-handle transaction lock, keyed by the caller's random handle key. */
export async function advisoryLockInputHandle(client: PoolClient, key: string) {
  await executeDatabaseQuery(
    queryDatabase(client).execute(sql`SELECT pg_catalog.pg_advisory_xact_lock(${key}::bigint)`),
  )
}
