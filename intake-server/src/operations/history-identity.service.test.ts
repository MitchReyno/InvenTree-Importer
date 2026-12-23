import { assert, describe, expect, test } from 'vitest'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { readHistoryId } from './history-identity.service.ts'

describe('history-identity.service', () => {
  test('a database has exactly one history identity', async () => {
    const read = (rows: { id: string }[]) =>
      readHistoryId(fakePool([{ match: 'history_identity', reply: () => rows }]).pool)

    assert.strictEqual(await read([{ id: 'history' }]), 'history')
    await expect(read([])).rejects.toThrow('history_identity_missing')
    await expect(read([{ id: 'a' }, { id: 'b' }])).rejects.toThrow('history_identity_missing')
  })
})
