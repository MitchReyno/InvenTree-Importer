import { assert, describe, test } from 'vitest'
import { kindsOfModel, recordModel } from './record-models.ts'

describe('record-models', () => {
  test('kinds that make one model share its records', () => {
    assert.sameMembers(kindsOfModel('create_company'), ['create_company', 'create_manufacturer'])
    assert.sameMembers(kindsOfModel('parameter'), ['parameter', 'parameter_fill'])
    assert.sameMembers(kindsOfModel('stock_attachment'), [
      'part_attachment',
      'datasheet_fill',
      'stock_attachment',
    ])
  })

  test('tags change an item, so they never take it from the create that made it', () => {
    assert.strictEqual(recordModel('stock_tags'), 'StockItem')
    assert.deepEqual(kindsOfModel('create_stock'), ['create_stock'])
  })

  test('a kind that makes no record of its own shares none', () => {
    assert.deepEqual(kindsOfModel('part_image'), [])
    assert.isNull(recordModel('unlisted'))
  })
})
