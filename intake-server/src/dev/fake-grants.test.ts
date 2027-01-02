import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, expect, test } from 'vitest'
import { grantFake } from './fake-grants.ts'

/** The grants made to `intake_fake` in a database holding these relations. */
async function granted(relations: { name: string; kind: string }[]) {
  const grants: string[] = []
  const { pool } = fakePool([
    { match: 'FROM pg_class', reply: () => relations },
    {
      match: /^GRANT /,
      reply: (_values, text) => {
        grants.push(text)
        return []
      },
    },
  ])
  await grantFake(pool, 'intake_fake')
  return grants
}

describe('fake-grants', () => {
  test('the mock changes the fake’s tables, reads its views and takes PKs from its sequences', async () => {
    const relations = [
      { name: 'fake_part', kind: 'r' },
      { name: 'fake_listed_supplier_part', kind: 'v' },
      { name: 'fake_catalogue_pk', kind: 'S' },
    ]

    assert.deepEqual(await granted(relations), [
      'GRANT SELECT, INSERT, UPDATE, DELETE ON fake_part TO intake_fake',
      'GRANT SELECT ON fake_listed_supplier_part TO intake_fake',
      'GRANT USAGE, SELECT ON SEQUENCE fake_catalogue_pk TO intake_fake',
    ])
  })

  test('a name that would need quoting is refused, never put in a statement', async () => {
    await expect(granted([{ name: 'fake_part; DROP', kind: 'r' }])).rejects.toThrow(
      /^invalid_fake_relation$/,
    )
  })
})
