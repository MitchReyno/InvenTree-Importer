import { assert, describe, expect, test } from 'vitest'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { operationalDatabase, requireOperationalDatabase } from './config.ts'

const URL_TEXT = 'postgresql://admin:p@127.0.0.1:5432/intake_main'

describe('config', () => {
  test('a loopback intake database with its own credentials is accepted', () => {
    assert.strictEqual(operationalDatabase(URL_TEXT).name, 'intake_main')
    for (const url of [
      'postgres://admin:p@localhost/intake_main',
      'postgresql://admin:p@[::1]:5433/intake_main',
      'postgresql://admin:p@127.0.0.1/intake%5Fmain',
    ]) {
      assert.strictEqual(operationalDatabase(url).name, 'intake_main', url)
    }
  })

  test('another host, database, scheme or anything libpq would expand is refused', () => {
    for (const url of [
      'postgresql://admin:p@db.example/intake_main',
      'postgresql://admin:p@127.0.0.1.example/intake_main',
      'mysql://admin:p@127.0.0.1/intake_main',
      'postgresql://admin:p@127.0.0.1/postgres',
      'postgresql://admin:p@127.0.0.1/intake_',
      'postgresql://admin:p@127.0.0.1/intake_a/b',
      'postgresql://admin:p@127.0.0.1/intake_main?host=db.example',
      'postgresql://admin:p@127.0.0.1/intake_main#x',
      'postgresql://admin@127.0.0.1/intake_main',
      'postgresql://:p@127.0.0.1/intake_main',
    ]) {
      assert.throws(
        () => operationalDatabase(url),
        'explicit_local_operational_database_required',
        url,
      )
    }
  })

  test('the pool must be on the database the URL names', async () => {
    const connected = (name: string) =>
      fakePool([{ match: 'current_database()', reply: () => [{ name }] }]).pool

    await requireOperationalDatabase(connected('intake_main'), URL_TEXT)
    await expect(requireOperationalDatabase(connected('intake_other'), URL_TEXT)).rejects.toThrow(
      'operational_database_mismatch',
    )
  })
})
