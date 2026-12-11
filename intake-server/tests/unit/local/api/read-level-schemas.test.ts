import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { schemas, SessionContinuation } from '@invimport/contracts'
import { FIXTURES } from '../../../support/paths.ts'
import { beforeCrashVocabulary } from '../../../support/read-level-schemas.ts'

const fixture = async (name: string): Promise<unknown> =>
  JSON.parse(await readFile(join(FIXTURES, name), 'utf8'))

const derived = (schema: unknown) => beforeCrashVocabulary(JSON.parse(JSON.stringify(schema)))

test('the continuation schema before the crash vocabulary is the one level-1 builds shipped', async () => {
  // `components.schemas.ProcessingJob.properties.continuation` of `origin/main`'s generated
  // OpenAPI before level 2.
  assert.deepEqual(
    derived(SessionContinuation),
    await fixture('level-1-session-continuation.schema.json'),
  )
})

test("today's session reads without the crash vocabulary are the ones level-2 builds shipped", async () => {
  // The three reads in `origin/main`'s generated OpenAPI at read level 2 (Match work and parked
  // jobs). Equal means a level-2 tab takes this server's level-2 response, and a tab from this
  // build takes everything a level-2 server sends, since level 3 only adds to them.
  const shipped = (await fixture('level-2-reads.schema.json')) as Record<string, unknown>
  for (const name of ['AgentSessionList', 'ProcessingSnapshot', 'SessionHistory'] as const) {
    assert.deepEqual(derived(schemas[name]), shipped[name], name)
  }
})
