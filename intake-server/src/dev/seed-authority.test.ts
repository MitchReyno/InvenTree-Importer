import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, expect, test } from 'vitest'
import { seedAuthority } from './seed-authority.ts'

function seeding(failing?: string) {
  const inserted: Record<string, readonly unknown[]> = {}
  const { pool, queries } = fakePool([
    { match: /^(?:BEGIN|COMMIT|ROLLBACK)/, reply: () => [] },
    {
      match: /^INSERT INTO/,
      reply: (values, text) => {
        const table = /^INSERT INTO (\w+)/.exec(text)![1]!
        if (table === failing) {
          throw new Error('insert_refused')
        }
        inserted[table] = values
        return []
      },
    },
  ])
  return { pool, inserted, statements: () => queries.map(({ text }) => text.split(/[ (]/)[0]) }
}

describe('seed-authority', () => {
  test('the operator, the target and its first context are saved together', async () => {
    const { pool, inserted, statements } = seeding()
    const contextHash = Buffer.alloc(32, 7)

    const { actor, target, context } = await seedAuthority(pool, {
      profile: 'protected-read-only',
      contextHash,
    })

    assert.deepEqual(inserted, {
      operator: [actor, 'development', `fixture-${actor}`],
      target: [target, context, 'protected-read-only'],
      target_context: [context, target, 1, contextHash],
    })
    assert.deepEqual(statements(), ['BEGIN', 'INSERT', 'INSERT', 'INSERT', 'COMMIT'])
  })

  test('a target that could not be given its context is not kept', async () => {
    const { pool, statements } = seeding('target_context')

    await expect(seedAuthority(pool)).rejects.toThrow('insert_refused')
    assert.strictEqual(statements().at(-1), 'ROLLBACK')
  })
})
