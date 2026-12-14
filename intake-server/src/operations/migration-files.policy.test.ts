import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdir } from 'node:fs/promises'
import { MIGRATION_FILE_NAME } from '#/operations/migration-files.ts'
import { describe } from 'node:test'

describe('migration-files', () => {
  const MIGRATIONS = new URL('../../migrations/', import.meta.url)

  /**
   * Numbers that two applied migrations already share. The runner records migrations by file name,
   * so a renamed one would be retried on every database that applied it, where its CREATE TABLE fails.
   */
  const SHARED_NUMBERS = new Map([
    ['0020', ['0020_agent_session_failure.sql', '0020_media_preview_renditions.sql']],
  ])

  function migrationNumber(name: string) {
    return name.slice(0, 4)
  }

  test('every entry in the migrations directory is a file the runner applies', async () => {
    const entries = await readdir(MIGRATIONS, { withFileTypes: true })
    const notFiles = entries.filter((entry) => !entry.isFile()).map((entry) => entry.name)
    const unmatched = entries
      .filter((entry) => entry.isFile() && !MIGRATION_FILE_NAME.test(entry.name))
      .map((entry) => entry.name)

    assert.deepEqual(
      notFiles,
      [],
      `migration entries must be regular files: replace or remove ${notFiles.join(', ')}`,
    )
    assert.deepEqual(
      unmatched,
      [],
      `the runner skips ${unmatched.join(', ')}, whose names it does not match`,
    )
  })

  test('no two migrations share a number, apart from the applied pair kept for compatibility', async () => {
    const names = (await readdir(MIGRATIONS)).filter((name) => MIGRATION_FILE_NAME.test(name))
    const byNumber = new Map<string, string[]>()
    for (const name of names.sort()) {
      const number = migrationNumber(name)
      byNumber.set(number, [...(byNumber.get(number) ?? []), name])
    }
    const shared = [...byNumber].filter(([, files]) => files.length > 1)

    assert.deepEqual(
      new Map(shared),
      SHARED_NUMBERS,
      'give a new migration the next unused number after the latest one on interactive-app',
    )
  })
})
