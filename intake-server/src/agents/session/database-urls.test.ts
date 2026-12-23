import { assert, test, describe } from 'vitest'
import { localDatabaseUrl, schedulerDatabaseUrl } from '#/agents/session/database-urls.ts'

describe('database-urls', () => {
  test('scheduler URLs that DBOS and pg read the same way are accepted', () => {
    for (const url of [
      'postgres://bench@127.0.0.1:5432/intake_0a1b',
      'postgres://bench@localhost/scheduler.demo',
      'postgres://bench@[::1]/scheduler%20demo',
    ]) {
      assert.strictEqual(schedulerDatabaseUrl(url), url)
    }
  })

  test('scheduler URLs DBOS would reject or read differently are refused', () => {
    for (const url of [
      'postgres://127.0.0.1/dbos',
      'postgres://bench@127.0.0.1/',
      `postgres://bench@127.0.0.1/${'s'.repeat(64)}`,
      'postgres://bench@127.0.0.1/a%E2',
    ]) {
      assert.throws(() => schedulerDatabaseUrl(url), /local_agent_database_required/, url)
    }
  })

  test('agent database URLs must name a loopback server without overrides or NULs', () => {
    assert.throws(() => localDatabaseUrl(undefined), /agent_database_required/)
    assert.throws(() => schedulerDatabaseUrl(''), /agent_database_required/)
    for (const url of [
      'postgres://bench@192.0.2.1/db',
      'postgres://bench@127.0.0.1/db?host=192.0.2.10',
      'postgres://bench@127.0.0.1/db?hostaddr=192.0.2.10',
      'postgres://bench@%2Ffixture/db?host=127.0.0.1',
      'postgres://bench@127.0.0.1/db?port=65536',
      'postgres://bench@127.0.0.1/db?application_name=a%00b',
      'mysql://bench@127.0.0.1/db',
    ]) {
      assert.throws(() => localDatabaseUrl(url), /local_agent_database_required/, url)
    }
  })

  for (const [label, url] of [
    ['whose scheduler database the driver cannot parse', 'postgres://127.0.0.1:5432/%C3'],
    ['whose scheduler database has no user', 'postgres://127.0.0.1:5432/dbos'],
    ['whose scheduler database port is out of range', 'postgres://dbos@127.0.0.1/dbos?port=65536'],
    ['whose scheduler database name decodes to a NUL', 'postgres://dbos@127.0.0.1:5432/%00'],
    [
      'whose scheduler database options decode to a NUL',
      'postgres://dbos@127.0.0.1:5432/dbos?application_name=bench%00intake',
    ],
    [
      'whose scheduler database authority is a socket path',
      'postgres://dbos@%2Ffixture/scheduler_db?host=127.0.0.1',
    ],
    [
      'whose scheduler database name is longer than DBOS allows',
      `postgres://bench@127.0.0.1/${'s'.repeat(64)}`,
    ],
  ] as const) {
    test(`refuses a scheduler URL ${label}`, () => {
      assert.throws(() => schedulerDatabaseUrl(url), /local_agent_database_required/)
    })
  }
})
