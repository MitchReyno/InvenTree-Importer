import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { database } from '#/db/database.ts'
import { migrate } from '#/operations/migrate.service.ts'
import { logDatabase } from './allocation-log.ts'

/** A shared server can take far longer over database DDL than an app's own statements may. */
const ADMIN_CONNECT_TIMEOUT_MS = 60_000
const ADMIN_STATEMENT_TIMEOUT_MS = 120_000
/** For a connection that stalls without closing; the server's own limit comes first. */
const ADMIN_QUERY_TIMEOUT_MS = ADMIN_STATEMENT_TIMEOUT_MS + 10_000

async function asAdmin(admin: URL, sql: string) {
  const client = new Client({
    connectionString: admin.toString(),
    connectionTimeoutMillis: ADMIN_CONNECT_TIMEOUT_MS,
    statement_timeout: ADMIN_STATEMENT_TIMEOUT_MS,
    query_timeout: ADMIN_QUERY_TIMEOUT_MS,
  })
  // A dropped connection fails its statement; without a listener its error would also crash.
  client.on('error', () => {})
  await client.connect()
  try {
    await client.query(sql)
  } finally {
    await client.end()
  }
}

/**
 * A new, migrated `intake_dev_*` database on the admin's server, connected as the admin. One whose
 * migrations fail is dropped: nothing has named it yet.
 */
export async function createRetainedDatabase(admin: URL) {
  const name = `intake_dev_${randomUUID().replaceAll('-', '')}`
  logDatabase(name)
  await asAdmin(admin, `CREATE DATABASE ${name}`)
  const url = new URL(admin)
  url.pathname = `/${name}`
  const db = database(url.toString())

  async function drop() {
    await db.close()
    await asAdmin(admin, `DROP DATABASE ${name}`)
  }

  try {
    await migrate(db.pool)
  } catch (error) {
    try {
      await drop()
    } catch (dropError) {
      throw new AggregateError([error, dropError], 'retained_database_not_dropped')
    }
    throw error
  }
  return { ...db, name, url: url.toString(), drop }
}

export type RetainedDatabase = Awaited<ReturnType<typeof createRetainedDatabase>>
