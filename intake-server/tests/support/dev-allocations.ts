import { readFile, rm } from 'node:fs/promises'
import { escapeIdentifier } from 'pg'
import { database } from '#/db/database.ts'
import { testAdminUrl } from './database.ts'

/** The log's text; only a log not yet written, before setup allocates anything, is empty. */
async function readLog(log: string) {
  try {
    return await readFile(log, 'utf8')
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return ''
    }
    throw error
  }
}

/**
 * The databases and roles development setup logged by name before creating each
 * (`src/dev/allocation-log.ts`). Cleanup reads only this, never `app.json`, so a setup that stopped
 * before saving its state or saved one no reader accepts still leaves nothing, and nothing setup
 * didn't create is dropped.
 */
export async function loggedAllocations(log: string) {
  const lines = (await readLog(log)).split('\n').filter(Boolean)
  const databases = lines.filter((line) => /^intake_dev_[a-f0-9]{32}$/.test(line))
  const roles = lines.flatMap((line) => /^role (intake_[a-z0-9_]+)$/.exec(line)?.[1] ?? [])
  return { databases, roles }
}

/** Which of these databases and roles the server still has. */
export async function remainingAllocations({
  databases,
  roles,
}: Awaited<ReturnType<typeof loggedAllocations>>): Promise<string[]> {
  const admin = database(testAdminUrl().toString(), 1)
  try {
    const left = await admin.pool.query<{ name: string }>(
      `SELECT datname AS name FROM pg_database WHERE datname = ANY ($1)
       UNION ALL SELECT rolname FROM pg_roles WHERE rolname = ANY ($2)`,
      [databases, roles],
    )
    return left.rows.map(({ name }) => name)
  } finally {
    await admin.close()
  }
}

/** Drops what the log names, checks none of it is left, then removes the log. */
export async function dropLoggedAllocations(log: string) {
  const allocations = await loggedAllocations(log)
  const admin = database(testAdminUrl().toString(), 1)
  try {
    for (const name of allocations.databases) {
      await admin.pool.query(`DROP DATABASE IF EXISTS ${escapeIdentifier(name)} WITH (FORCE)`)
    }
    for (const role of allocations.roles) {
      await admin.pool.query(`DROP ROLE IF EXISTS ${escapeIdentifier(role)}`)
    }
  } finally {
    await admin.close()
  }
  const left = await remainingAllocations(allocations)
  if (left.length > 0) {
    throw new Error(`setup left behind: ${left.join(', ')}`)
  }
  await rm(log, { force: true })
}
