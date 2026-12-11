import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { schemas, SessionContinuation } from '../../../src/index.ts'
import { beforeCrashVocabulary } from '../../support/read-level-schemas.ts'

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../fixtures/${name}`, import.meta.url), 'utf8'))

const derived = (schema: unknown) => beforeCrashVocabulary(JSON.parse(JSON.stringify(schema)))

test('the continuation schema before the crash vocabulary is the one level-1 builds shipped', () => {
  // `components.schemas.ProcessingJob.properties.continuation` of `origin/main`'s generated
  // OpenAPI before level 2.
  assert.deepEqual(
    derived(SessionContinuation),
    fixture('level-1-session-continuation.schema.json'),
  )
})

test("today's session reads without the crash vocabulary are the ones level-2 builds shipped", () => {
  // The three reads in `origin/main`'s generated OpenAPI at read level 2 (Match work and parked
  // jobs). Equal means a level-2 tab takes a level-2 response built from today's schemas, and a
  // tab from this build takes everything a level-2 server sends, since level 3 only adds to them.
  // The intake server's PG tests validate its real level-1 and level-2 responses against these
  // recorded schemas.
  const shipped = fixture('level-2-reads.schema.json') as Record<string, unknown>
  for (const name of ['AgentSessionList', 'ProcessingSnapshot', 'SessionHistory'] as const) {
    assert.deepEqual(derived(schemas[name]), shipped[name], name)
  }
})
