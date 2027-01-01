import { assert, describe, test } from 'vitest'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { ensureServerLogin, raiseConnectionLimit } from './connection-limit.ts'

function limits(current: number | undefined) {
  return fakePool([
    {
      match: 'FROM pg_roles',
      reply: () => (current === undefined ? [] : [{ limit: current }]),
    },
    { match: 'ALTER ROLE', reply: () => [] },
    { match: 'CREATE ROLE', reply: () => [] },
  ])
}

describe('connection-limit', () => {
  test('a lower limit is raised to the minimum, with the role name quoted', async () => {
    const { pool, queries } = limits(4)
    await raiseConnectionLimit(pool, 'odd"role', 12)

    assert.deepEqual(queries[0]!.values, ['odd"role'])
    assert.strictEqual(queries[1]!.text, 'ALTER ROLE "odd""role" CONNECTION LIMIT 12')
  })

  test('an equal, higher or unlimited role, and one that is gone, are left alone', async () => {
    for (const current of [12, 20, -1, undefined]) {
      const { pool, queries } = limits(current)
      await raiseConnectionLimit(pool, 'role', 12)

      assert.lengthOf(queries, 1, String(current))
    }
  })

  test('a missing server login is created with its limit, and one made with less room is raised', async () => {
    for (const [found, last] of [
      [
        undefined,
        `CREATE ROLE "web" LOGIN PASSWORD 'it''s' NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT 10`,
      ],
      [8, 'ALTER ROLE "web" CONNECTION LIMIT 10'],
    ] as const) {
      const { pool, queries } = limits(found)
      await ensureServerLogin(pool, 'web', "it's", 10)

      assert.strictEqual(queries.at(-1)!.text, last)
    }
  })
})
