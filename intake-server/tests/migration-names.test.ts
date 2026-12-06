import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdir } from 'node:fs/promises'
import { MIGRATION_FILE_NAME } from '#/operations/migrate.ts'

const MIGRATIONS = new URL('../migrations/', import.meta.url)

/**
 * Numbers that two applied migrations already share. Renaming either would make every existing
 * database apply it again, because the runner records migrations by file name.
 */
const SHARED_NUMBERS = new Map([
  ['0020', ['0020_agent_session_failure.sql', '0020_media_preview_renditions.sql']],
])

function migrationNumber(name: string) {
  return name.slice(0, 4)
}

test('every file in the migrations directory is one the runner applies', async () => {
  const names = await readdir(MIGRATIONS)
  const skipped = names.filter((name) => !MIGRATION_FILE_NAME.test(name))

  assert.deepEqual(skipped, [], `the runner never applies ${skipped.join(', ')}`)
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
