import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, expect, test } from 'vitest'
import { grantMedia } from './grants.ts'

describe('grants', () => {
  test('a role that is not one of the server’s own is never put in a statement', async () => {
    const { pool, queries } = fakePool([])

    for (const role of ['postgres', 'intake_', 'intake_api; DROP TABLE media_blob', 'Intake_api']) {
      await expect(grantMedia(pool, role, 'api')).rejects.toThrow('invalid_runtime_role')
    }
    assert.lengthOf(queries, 0)
  })
})
