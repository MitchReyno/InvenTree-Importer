import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { SessionContinuation } from '@invimport/contracts'
import { levelOne } from './support/read-level-one.ts'

test('the level-1 continuation schema is the one level-1 builds shipped', async () => {
  // Saved from `origin/main`'s `contracts/generated/openapi.json` before level 2 added `crashed`
  // and `lot_group` (`components.schemas.ProcessingJob.properties.continuation`).
  const shipped: unknown = JSON.parse(
    await readFile(
      new URL('./fixtures/level-1-session-continuation.schema.json', import.meta.url),
      'utf8',
    ),
  )
  assert.deepEqual(levelOne(JSON.parse(JSON.stringify(SessionContinuation))), shipped)
})
