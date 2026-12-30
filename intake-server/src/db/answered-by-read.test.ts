import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, expect, test } from 'vitest'
import { answeredByRead } from './answered-by-read.ts'

describe('answeredByRead', () => {
  const database = () => fakePool([{ match: /./, reply: () => [{ state: 'now' }] }])
  const read = async (client: Parameters<Parameters<typeof answeredByRead>[1]>[0]) =>
    (await client.query<{ state: string }>('SELECT state')).rows[0]!.state
  const sent = ({ queries }: ReturnType<typeof database>) => queries.map(({ text }) => text)

  test('a change is answered from inside its own transaction', async () => {
    const db = database()

    const answer = await answeredByRead(db.pool, read, async (_client, applied) => applied())

    assert.strictEqual(answer, 'now')
    assert.deepEqual(sent(db), ['BEGIN', 'SELECT state', 'COMMIT'])
  })

  test('a replay is answered from a read of its own', async () => {
    const db = database()

    const answer = await answeredByRead(db.pool, read, async () => ({ revision: '1' }))

    assert.strictEqual(answer, 'now')
    assert.deepEqual(sent(db), [
      'BEGIN',
      'COMMIT',
      'BEGIN',
      'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY',
      'SELECT state',
      'COMMIT',
    ])
  })

  test('a change whose state can’t be read isn’t saved', async () => {
    const db = database()
    const broken = () => Promise.reject(new Error('unreadable'))

    await expect(
      answeredByRead(db.pool, broken, async (_client, applied) => applied()),
    ).rejects.toThrow('unreadable')

    assert.deepEqual(sent(db), ['BEGIN', 'ROLLBACK'])
  })
})
