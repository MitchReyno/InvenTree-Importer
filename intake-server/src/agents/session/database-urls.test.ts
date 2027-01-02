import { assert, test, describe } from 'vitest'
import { localDatabaseUrl } from '#/agents/session/database-urls.ts'

describe('database-urls', () => {
  test('loopback URLs the driver reads the same way are accepted', () => {
    for (const url of [
      'postgres://bench@127.0.0.1:5432/intake_0a1b',
      'postgres://bench@localhost/intake.demo',
      'postgres://bench@[::1]/intake%20demo',
    ]) {
      assert.strictEqual(localDatabaseUrl(url), url)
    }
  })

  test('agent database URLs must name a loopback server without overrides or NULs', () => {
    assert.throws(() => localDatabaseUrl(undefined), /agent_database_required/)
    assert.throws(() => localDatabaseUrl(''), /agent_database_required/)
    for (const url of [
      'postgres://bench@192.0.2.1/db',
      'postgres://bench@127.0.0.1/db?host=192.0.2.10',
      'postgres://bench@127.0.0.1/db?hostaddr=192.0.2.10',
      'postgres://bench@%2Ffixture/db?host=127.0.0.1',
      'postgres://bench@127.0.0.1/db?port=65536',
      'postgres://bench@127.0.0.1/db?application_name=a%00b',
      'mysql://bench@127.0.0.1/db',
      'postgres://127.0.0.1:5432/%C3',
      'postgres://bench@127.0.0.1:5432/%00',
    ]) {
      assert.throws(() => localDatabaseUrl(url), /local_agent_database_required/, url)
    }
  })
})
