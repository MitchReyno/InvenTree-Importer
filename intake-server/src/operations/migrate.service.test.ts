import { fakePool } from '@invimport/test-kit/fake-pool'
import { readFile } from 'node:fs/promises'
import { assert, describe, expect, test } from 'vitest'
import { expectedMigrations } from './compatibility.service.ts'
import { migrate } from './migrate.service.ts'

const MIGRATIONS = new URL('../../migrations/', import.meta.url)

/** A database whose ledger holds `applied`, and the migrations run on it since. */
function database(applied: { name: string; sha256: string }[] = [], failing?: string) {
  const ledger = new Map(applied.map(({ name, sha256 }) => [name, sha256]))
  const ran: string[] = []
  const fake = fakePool([
    { match: /^(BEGIN|COMMIT|ROLLBACK)/, reply: () => [] },
    { match: /^SELECT pg_advisory_xact_lock/, reply: () => [] },
    { match: /^CREATE TABLE IF NOT EXISTS schema_migration /, reply: () => [] },
    {
      match: 'SELECT sha256 FROM schema_migration',
      reply: ([name]) =>
        ledger.has(name as string) ? [{ sha256: ledger.get(name as string) }] : [],
    },
    {
      match: /^INSERT INTO schema_migration/,
      reply: ([name, sha256]) => {
        ledger.set(name as string, sha256 as string)
        return []
      },
    },
    {
      // Any other statement is a migration's own SQL.
      match: /./s,
      reply: (_values, text) => {
        if (text === failing) {
          throw new Error('migration_failed')
        }
        ran.push(text)
        return []
      },
    },
  ])
  const position = (text: RegExp) => fake.queries.findIndex((query) => text.test(query.text))
  return { ...fake, ledger, ran, position }
}
const sql = (name: string) => readFile(new URL(name, MIGRATIONS), 'utf8')

describe('migrate.service', () => {
  test('a new database runs every migration in order, and records each', async () => {
    const { pool, ledger, ran } = database()

    await migrate(pool)

    const expected = await expectedMigrations()
    assert.deepEqual(
      [...ledger],
      expected.map(({ name, sha256 }) => [name, sha256]),
    )
    assert.deepEqual(ran, await Promise.all(expected.map(({ name }) => sql(name))))
  })

  test('only migrations not yet recorded are run', async () => {
    const expected = await expectedMigrations()
    const last = expected.at(-1)!
    const { pool, ledger, ran } = database(expected.slice(0, -1))

    await migrate(pool)
    await migrate(pool)

    assert.deepEqual(ran, [await sql(last.name)])
    assert.strictEqual(ledger.size, expected.length)
  })

  test('an applied migration whose file has changed stops everything', async () => {
    const [first] = await expectedMigrations()
    const { pool, ran, position } = database([{ ...first!, sha256: '0'.repeat(64) }])

    await expect(migrate(pool)).rejects.toThrow('migration_drift')
    assert.deepEqual(ran, [])
    assert.isAtLeast(position(/^ROLLBACK/), 0)
  })

  test('it is one transaction, under the lock from the start', async () => {
    const expected = await expectedMigrations()
    const failing = await sql(expected.at(-1)!.name)
    const { pool, position, releases } = database(expected.slice(0, -1), failing)

    await expect(migrate(pool)).rejects.toThrow('migration_failed')

    assert.isAtLeast(position(/^BEGIN/), 0)
    assert.isTrue(position(/^BEGIN/) < position(/advisory_xact_lock/))
    assert.isTrue(position(/advisory_xact_lock/) < position(/^CREATE TABLE IF NOT EXISTS/))
    assert.isAtLeast(position(/^ROLLBACK/), 0)
    assert.strictEqual(position(/^COMMIT/), -1)
    assert.lengthOf(releases, 1)
  })
})
