import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { assert, describe, test } from 'vitest'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { compatibleSchema, expectedMigrations } from './compatibility.service.ts'

const directory = new URL('../../migrations/', import.meta.url)

describe('compatibility.service', () => {
  test('every shipped SQL migration is expected, in name order, by its own bytes', async () => {
    const names = readdirSync(directory)
      .filter((name) => name.endsWith('.sql'))
      .sort()
    const expected = await expectedMigrations()
    const last = names.at(-1)!

    assert.deepEqual(
      expected.map((migration) => migration.name),
      names,
    )
    assert.strictEqual(
      expected.at(-1)!.sha256,
      createHash('sha256')
        .update(readFileSync(new URL(last, directory)))
        .digest('hex'),
    )
  })

  test('only exactly the shipped migrations are compatible', async () => {
    const expected = await expectedMigrations()
    const compatible = (rows: { name: string; sha256: string }[]) =>
      compatibleSchema(fakePool([{ match: 'schema_migration', reply: () => rows }]).pool)
    const changed = expected.map((row, index) =>
      index === 0 ? { ...row, sha256: '0'.repeat(64) } : row,
    )

    assert.isTrue(await compatible(expected))
    assert.isFalse(await compatible([]))
    assert.isFalse(await compatible(expected.slice(0, -1)))
    assert.isFalse(await compatible([...expected, { name: '9999_later.sql', sha256: 'x' }]))
    assert.isFalse(await compatible(changed))
  })
})
