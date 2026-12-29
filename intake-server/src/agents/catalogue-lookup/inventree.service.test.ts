import { assert, describe, test } from 'vitest'
import type { CatalogueReader } from '#/capture/catalogue.ts'
import type { MatchCompany } from '#/inventory/match-reads.ts'
import { inventreeLookups, type LookupReaders } from './inventree.service.ts'

const company = (pk: number, name: string, manufacturer = true): MatchCompany => ({
  pk: String(pk),
  name,
  email: null,
  is_manufacturer: manufacturer,
  is_supplier: false,
})

/** Match's company reads over `answers`, by the text searched for. */
function companies(answers: Record<string, { rows: MatchCompany[]; count?: number } | null>) {
  const asked: string[] = []
  const list = async ({ search, limit }: { search: string; limit: number }) => {
    asked.push(search)
    const answer = answers[search]
    return answer
      ? {
          kind: 'found',
          count: answer.count ?? answer.rows.length,
          rows: answer.rows.slice(0, limit),
        }
      : { kind: 'unavailable', reason: 'transport' }
  }
  const match = { list } as unknown as LookupReaders['match']
  const lookups = inventreeLookups({ catalogue: {} as CatalogueReader, match })
  return { asked, search: (query: string) => lookups.search('company', query) }
}

const names = (found: { matches: { name: string }[] }) => found.matches.map(({ name }) => name)

describe('searching InvenTree for a company', () => {
  test('a name with no ending to drop is searched once', async () => {
    const { asked, search } = companies({ Zilog: { rows: [company(1, 'Zilog')] } })
    assert.deepEqual(names(await search('Zilog')), ['Zilog'])
    assert.deepEqual(asked, ['Zilog'])
  })

  test('one with an ending is searched without it too, and each match is listed once', async () => {
    const { asked, search } = companies({
      'Texas Instruments Inc': { rows: [company(9, 'Texas Instruments Inc (old)')] },
      'texas instruments': {
        rows: [
          company(3, 'A Texas Instruments reseller', false),
          company(4, 'Texas Instruments'),
          company(9, 'Texas Instruments Inc (old)'),
        ],
      },
    })
    const found = await search('Texas Instruments Inc')
    assert.deepEqual(asked, ['Texas Instruments Inc', 'texas instruments'])
    assert.deepEqual(names(found), [
      'Texas Instruments Inc (old)',
      'Texas Instruments',
      'A Texas Instruments reseller',
    ])
    assert.strictEqual(found.total, 3)
  })

  test('a short name with many matches lists those that agree first, and is partial', async () => {
    const others = Array.from({ length: 99 }, (_, index) => company(100 + index, `Aeon ${index}`))
    const { search } = companies({
      'ON Semiconductor': { rows: [] },
      on: { rows: [...others, company(5, 'On Electronics')], count: 240 },
    })
    const found = await search('ON Semiconductor')
    assert.strictEqual(names(found)[0], 'On Electronics')
    assert.strictEqual(found.matches.length, 25)
    assert.strictEqual(found.total, 240)
  })

  test('a name longer than an answer holds makes the search unusable', async () => {
    const named = (length: number) =>
      companies({ Zilog: { rows: [company(1, 'Z'.repeat(length))] } })
    assert.strictEqual((await named(256).search('Zilog')).matches.length, 1)
    const failed = await named(257)
      .search('Zilog')
      .catch((error: Error) => error)
    assert.propertyVal(failed, 'message', 'company_search_unavailable')
  })

  test('either search failing is an error, never fewer matches', async () => {
    const { search } = companies({ 'Acme Ltd': { rows: [company(1, 'Acme Ltd')] }, acme: null })
    const failed = await search('Acme Ltd').catch((error: Error) => error)
    assert.propertyVal(failed, 'message', 'company_search_unavailable')
  })
})
