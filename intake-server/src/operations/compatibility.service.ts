import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'

import type { Pool, PoolClient } from 'pg'

import { MIGRATION_FILE_NAME } from './migration-files.ts'
import { readAppliedMigrations } from './migrations.repository.ts'

export async function expectedMigrations() {
  const directory = new URL('../../migrations/', import.meta.url)
  return Promise.all(
    (await readdir(directory))
      .filter((name) => MIGRATION_FILE_NAME.test(name))
      .sort()
      .map(async (name) => ({
        name,
        sha256: createHash('sha256')
          .update(await readFile(new URL(name, directory)))
          .digest('hex'),
      })),
  )
}

/** Inspection only. An unknown version is quarantine, never automatic DDL or plan reinterpretation. */
export async function compatibleSchema(connection: Pool | PoolClient): Promise<boolean> {
  const expected = await expectedMigrations()
  const actual = await readAppliedMigrations(connection)
  return (
    actual.rows.length === expected.length &&
    actual.rows.every(
      (row, index) => row.name === expected[index].name && row.sha256 === expected[index].sha256,
    )
  )
}
