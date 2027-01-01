import { assert, describe, test } from 'vitest'
import { isUpdate, writeTarget } from './write-target.ts'

describe('write-target', () => {
  test('an update and a link name the one record they can change', () => {
    const update = { kind: 'parameter_fill', updatedPk: '5501', body: { pk: '5501' } }
    const link = { kind: 'link_stock_barcode', linkedPk: '7101', body: {} }

    assert.deepEqual([writeTarget(update), isUpdate(update)], ['5501', true])
    assert.deepEqual([writeTarget(link), isUpdate(link)], ['7101', false])
  })

  test('a create, an upload or an unreadable request names none', () => {
    for (const specification of [
      { kind: 'create_part', body: { name: 'R1' } },
      { kind: 'datasheet_fill', partPk: '144', body: {} },
      { kind: 'parameter_fill', updatedPk: 5501 },
      null,
      'updatedPk',
    ]) {
      assert.deepEqual([writeTarget(specification), isUpdate(specification)], [null, false])
    }
  })
})
