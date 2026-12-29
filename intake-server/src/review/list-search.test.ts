import { assert, describe, test } from 'vitest'
import type { MatchReader } from '#/inventory/match-reads.ts'
import { pageOf, searchList } from './list-search.ts'

type Page = { rows: number[]; count: number } | null

/** A search of these pages for one PK, with the offsets it read. */
async function searched(pages: Page[], wanted = '0') {
  const offsets: number[] = []
  const reader = {
    async list({ offset }: { offset: number }) {
      offsets.push(offset)
      const page = pages[offset / 100]
      return page
        ? { kind: 'found', count: page.count, rows: page.rows.map((pk) => ({ pk: String(pk) })) }
        : { kind: 'unavailable', reason: 'status' }
    },
  } as unknown as MatchReader
  const found = await searchList(
    reader,
    { kind: 'list_companies', search: 'x', limit: 100, offset: 0 },
    (rows: { pk: string }[]) => rows.find(({ pk }) => pk === wanted)?.pk ?? null,
  )
  return { found, offsets }
}
const from = (first: number, count = 100) => Array.from({ length: count }, (_, n) => first + n)

describe('list-search', () => {
  test('stops at the first page that has it', async () => {
    const pages = [
      { rows: from(1), count: 250 },
      { rows: from(101), count: 250 },
    ]
    assert.deepEqual(await searched(pages, '150'), { found: '150', offsets: [0, 100] })
  })

  test('says it isn’t there only once every row was read', async () => {
    assert.isNull((await searched([{ rows: [], count: 0 }])).found)
    const whole = [
      { rows: from(1), count: 150 },
      { rows: from(101, 50), count: 150 },
    ]
    assert.isNull((await searched(whole)).found)
    const [first, second] = whole
    for (const pages of [
      [null],
      [first!, null],
      [first!, { ...second!, count: 151 }],
      [first!, { rows: from(100, 50), count: 150 }],
      [first!, { rows: [], count: 150 }],
    ]) {
      assert.strictEqual((await searched(pages)).found, 'unknown')
    }
  })

  test('gives up on a list too long to read', async () => {
    const pages = from(0, 6).map((n) => ({ rows: from(n * 100 + 1), count: 600 }))
    const { found, offsets } = await searched(pages)
    assert.strictEqual(found, 'too_many')
    assert.lengthOf(offsets, 5)
  })

  test('a list without pages has only its first', () => {
    const operation = { kind: 'list_category_parameters', category: '81' } as const
    assert.deepEqual(pageOf(operation, 3), operation)
  })
})
