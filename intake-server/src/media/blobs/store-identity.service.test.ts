import type { Pool } from 'pg'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, expect, test } from 'vitest'
import { readMediaStoreIdentity } from './store-identity.service.ts'

const identity = (rows: object[]) =>
  readMediaStoreIdentity(
    fakePool([{ match: 'media_store_identity', reply: () => rows }]).pool as unknown as Pool,
  )

describe('store-identity.service', () => {
  test('the store has the one identity its migration made', async () => {
    assert.strictEqual(await identity([{ store_id: testId('a', 1) }]), testId('a', 1))
    await expect(identity([])).rejects.toThrow('media_store_identity_missing')
    await expect(identity([{ store_id: 'store' }])).rejects.toThrow()
  })
})
