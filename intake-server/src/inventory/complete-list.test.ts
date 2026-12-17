import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import { proveCompleteList } from '#/inventory/complete-list.ts'

describe('complete-list', () => {
  const row = (pk: string, model_type = 'part', model_id = '144') => ({ pk, model_type, model_id })
  const scope = { model: 'part', id: '144' }

  test('a list is proved complete only by one stable, unique, in-scope page holding every row', () => {
    const cases: {
      name: string
      pages: { count: number; rows: ReturnType<typeof row>[] }[]
      complete: boolean
    }[] = [
      {
        name: 'one page holding every row',
        pages: [{ count: 2, rows: [row('1'), row('2')] }],
        complete: true,
      },
      { name: 'empty with count 0', pages: [{ count: 0, rows: [] }], complete: true },
      { name: 'a repeated PK', pages: [{ count: 2, rows: [row('1'), row('1')] }], complete: false },
      { name: 'another model', pages: [{ count: 1, rows: [row('1', 'stock')] }], complete: false },
      {
        name: 'another id',
        pages: [{ count: 1, rows: [row('1', 'part', '145')] }],
        complete: false,
      },
      { name: 'a short page', pages: [{ count: 3, rows: [row('1'), row('2')] }], complete: false },
      {
        name: 'more than one page',
        pages: [
          { count: 2, rows: [row('1')] },
          { count: 2, rows: [row('2')] },
        ],
        complete: false,
      },
      {
        name: 'a count that changes',
        pages: [
          { count: 1, rows: [row('1')] },
          { count: 2, rows: [row('1'), row('2')] },
        ],
        complete: false,
      },
      { name: 'no page', pages: [], complete: false },
    ]
    for (const item of cases) {
      const proof = proveCompleteList(item.pages, scope)
      assert.strictEqual(proof.kind === 'complete', item.complete, item.name)
      if (proof.kind === 'complete') {
        assert.deepEqual(proof.rows, item.pages[0].rows, item.name)
      }
    }
  })

  test('a list of rows that belong to no Part is proved without a scope', () => {
    assert.strictEqual(
      proveCompleteList([{ count: 1, rows: [{ pk: '1' }] }], null).kind,
      'complete',
    )
    assert.strictEqual(
      proveCompleteList([{ count: 2, rows: [{ pk: '1' }, { pk: '1' }] }], null).kind,
      'unknown',
    )
  })
})
