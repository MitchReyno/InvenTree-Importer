import { useSystemClock } from '#test/support/clocks.ts'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, expect, test } from 'vitest'
import { prepareFakeInventory, startFakeInventory } from './fake-inventory.ts'
import { FAKE_READER_TOKEN } from './fake-tokens.ts'

useSystemClock()

describe('fake-inventory', () => {
  test('the mock answers later where it was prepared, without making its tables again', async () => {
    const answers = [{ match: '', reply: () => [{ fault: 'none', id: '1' }] }]
    const preparing = fakePool(answers)
    const origin = await prepareFakeInventory(preparing.pool)
    assert.isTrue(preparing.queries.some(({ text }) => text.includes('CREATE TABLE')))

    const starting = fakePool(answers)
    const fake = await startFakeInventory(starting.pool, origin)
    try {
      assert.strictEqual(fake.origin, origin)
      assert.isFalse(starting.queries.some(({ text }) => text.includes('CREATE')))
      assert.isTrue(starting.queries.some(({ text }) => text.includes('fake_part')))
      const reply = await fetch(`${origin}/api/`, {
        headers: { authorization: `Token ${FAKE_READER_TOKEN}` },
      })
      assert.strictEqual(((await reply.json()) as { version: string }).version, '1.7.8')
    } finally {
      await fake.close()
    }
  })

  test('tables from before each record had one place stop the mock before it writes', async () => {
    const { pool, queries } = fakePool([
      { match: 'to_regclass', reply: () => [{ outdated: true }] },
      { match: '', reply: () => [] },
    ])

    await expect(startFakeInventory(pool, 'http://127.0.0.1:1')).rejects.toThrow(
      /^mock_inventory_outdated$/,
    )
    assert.lengthOf(queries, 1)
  })
})
