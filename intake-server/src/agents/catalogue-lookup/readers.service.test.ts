import { assert, describe, test } from 'vitest'
import missingCompany from '#test/fixtures/inventree-1.7.8/company_read_missing.json' with { type: 'json' }
import { useSystemClock } from '#test/support/clocks.ts'
import { inventreeLookups } from './inventree.service.ts'
import { lookupReaders } from './readers.service.ts'

useSystemClock()

const unexpected = async (): Promise<Response> => {
  throw new Error('no list is read')
}

/** What a read of record 999 comes to when InvenTree's address answers with `body`. */
function read(kind: 'category' | 'company', body: string | null, status = 404) {
  const readers = lookupReaders({
    targetContextId: '1c6f9a52-4e1d-4c1a-9f65-1a2b3c4d5e03',
    list: unexpected,
    matchList: unexpected,
    read: async () => new Response(body, { status }),
  })
  return inventreeLookups(readers).read(kind, '999')
}

/** Why a read was refused: the lookup's own error, never one this test caused. */
const refusal = async (outcome: Promise<unknown>) =>
  outcome.then(
    () => 'answered',
    (error: Error) => error.message,
  )

describe('a record InvenTree’s address answers 404 for', () => {
  const missing = JSON.stringify(missingCompany.response.body)
  const noCategory = missing.replace('Company', 'PartCategory')

  test('is missing when InvenTree says so', async () => {
    assert.strictEqual(await read('company', missing), 'not_found')
    assert.strictEqual(await read('category', noCategory), 'not_found')
  })

  test('is not known to be missing when anything else answers', async () => {
    const pages = [
      '<html><body>404 Not Found</body></html>',
      '{}',
      '',
      null,
      JSON.stringify({ detail: 'Not found.' }),
      'x'.repeat(70_000),
    ]
    for (const page of pages) {
      assert.strictEqual(await refusal(read('company', page)), 'company_read_unavailable')
      assert.strictEqual(await refusal(read('category', page)), 'category_read_unavailable')
    }
    assert.strictEqual(await refusal(read('company', noCategory)), 'company_read_unavailable')
    assert.strictEqual(await refusal(read('company', missing, 503)), 'company_read_unavailable')
  })

  test('a numeric search keeps its matches when something else answers for that ID', async () => {
    const row = { pk: 7, name: '18650', pathstring: 'Batteries/18650', description: '' }
    const results = [{ ...row, parent: null, structural: false }]
    const page = { count: 1, next: null, previous: null, results }
    const { search } = inventreeLookups(
      lookupReaders({
        targetContextId: '1c6f9a52-4e1d-4c1a-9f65-1a2b3c4d5e03',
        list: async () => Response.json(page),
        matchList: unexpected,
        read: async () => new Response('<html>404 Not Found</html>', { status: 404 }),
      }),
    )
    const { matches } = await search('category', '18650')
    assert.deepEqual(
      matches.map(({ pk }) => pk),
      ['7'],
    )
  })
})
