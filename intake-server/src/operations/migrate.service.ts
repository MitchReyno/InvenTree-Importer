import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'

import type { Pool } from 'pg'

import { transaction } from '#/db/database.ts'

import { MIGRATION_FILE_NAME } from './migration-files.ts'
import {
  createMigrationLedger,
  lockMigrations,
  readMigrationDigest,
  recordMigration,
  runMigration,
} from './migrations.repository.ts'

export async function migrate(pool: Pool): Promise<void> {
  const directory = new URL('../../migrations/', import.meta.url)
  await transaction(pool, async (client) => {
    await lockMigrations(client)
    await createMigrationLedger(client)
    for (const name of (await readdir(directory))
      .filter((name) => MIGRATION_FILE_NAME.test(name))
      .sort()) {
      const sql = await readFile(new URL(name, directory), 'utf8')
      const digest = createHash('sha256').update(sql).digest('hex')
      const existing = await readMigrationDigest(client, name)
      if (existing.rowCount) {
        if (existing.rows[0].sha256 !== digest) {
          throw new Error('migration_drift')
        }
      } else {
        await runMigration(client, sql)
        await recordMigration(client, name, digest)
      }
    }
  })
}
