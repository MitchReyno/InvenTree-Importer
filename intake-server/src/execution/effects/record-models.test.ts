import { assert, describe, test } from 'vitest'
import { kindsOfModel, makesRecord, recordModel } from './record-models.ts'

describe('record-models', () => {
  test('kinds that make one model share its records', () => {
    assert.sameMembers(kindsOfModel('create_company'), ['create_company', 'create_manufacturer'])
    assert.sameMembers(kindsOfModel('parameter'), ['parameter', 'parameter_fill'])
    assert.sameMembers(kindsOfModel('stock_attachment'), [
      'part_attachment',
      'datasheet_fill',
      'stock_attachment',
      'manufacturer_datasheet',
    ])
  })

  test('tags change an item, so they never take it from the create that made it', () => {
    assert.strictEqual(recordModel('stock_tags'), 'StockItem')
    assert.deepEqual(kindsOfModel('create_stock'), ['create_stock'])
  })

  test('a note is a record of its own, not a change to what it is on', () => {
    assert.strictEqual(recordModel('stock_note'), 'Note')
    assert.deepEqual(kindsOfModel('stock_note'), ['stock_note', 'order_note'])
  })

  test('an existing Part’s new value changes its row, and its company parts are records of their own', () => {
    assert.strictEqual(recordModel('parameter_change'), 'Parameter')
    assert.isFalse(makesRecord('parameter_change'))
    assert.isTrue(makesRecord('add_manufacturer_part'))
    assert.sameMembers(kindsOfModel('supplier'), ['supplier', 'add_supplier_part'])
    assert.isFalse(makesRecord('link_stock_barcode'))
  })

  test('a kind that makes no record of its own shares none', () => {
    assert.deepEqual(kindsOfModel('part_image'), [])
    assert.isNull(recordModel('unlisted'))
  })
})
