import { useSystemClock } from '#test/support/clocks.ts'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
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
      assert.isTrue(starting.queries.some(({ text }) => text.includes('fake_match_part')))
      const reply = await fetch(`${origin}/api/`, {
        headers: { authorization: `Token ${FAKE_READER_TOKEN}` },
      })
      assert.strictEqual(((await reply.json()) as { version: string }).version, '1.7.8')
    } finally {
      await fake.close()
    }
  })
})
