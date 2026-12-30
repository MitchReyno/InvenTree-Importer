import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { recordingsOf } from '#test/support/inventree-recordings.ts'
import {
  heldLineOf,
  heldOrderOf,
  linePageOf,
  orderPageOf,
  partFlagsOf,
  settingOf,
} from './order-replies.ts'

useSystemClock()

const { sequenceNamed } = recordingsOf('1.7.8')
const body = (name: string, step: number) => sequenceNamed(name).steps[step]!.response.body
const bytes = (value: unknown) => Buffer.from(JSON.stringify(value))
const ORDER = bytes(body('sequence_order_issue', 4))
const LINE = bytes(body('sequence_receive', 3))
const LINES = bytes(body('sequence_order_complete', 9))
const page = (...results: unknown[]) =>
  bytes({ count: results.length, next: null, previous: null, results })

describe('order-replies', () => {
  test('an order or line is read only as the one asked for', () => {
    assert.include(heldOrderOf(ORDER, '61')!, { pk: '61', status: 'placed', number: 'OR-1001' })
    assert.isNull(heldOrderOf(ORDER, '62'))
    assert.include(heldLineOf(LINE, { pk: '84', order: '61' })!, { pk: '84', supplierPart: '30' })
    assert.isNull(heldLineOf(LINE, { pk: '85', order: '61' }))
    assert.isNull(heldLineOf(LINE, { pk: '84', order: '62' }))
  })

  test('a page keeps InvenTree’s count of every row', () => {
    const lines = linePageOf(LINES, 100, '61')!
    assert.strictEqual(lines.count, 8)
    assert.lengthOf(lines.rows, 8)
    assert.isNull(linePageOf(LINES, 100, '62'))
    const orders = orderPageOf(page(body('sequence_order_issue', 4)), 100)!
    assert.deepEqual(
      orders.rows.map(({ pk }) => pk),
      ['61'],
    )
    assert.deepEqual(orderPageOf(page(), 100), { count: 0, rows: [] })
  })

  test('a setting is read by its own name', () => {
    const setting = bytes(body('sequence_order_settings', 0))
    assert.isFalse(settingOf(setting, 'PURCHASEORDER_AUTO_COMPLETE'))
    assert.isNull(settingOf(setting, 'PURCHASEORDER_CONVERT_CURRENCY'))
  })

  test('bytes that aren’t the record read as nothing', () => {
    for (const broken of [Buffer.from([0xff]), Buffer.from('{'), bytes([]), bytes({ pk: 61 })]) {
      assert.isNull(heldOrderOf(broken, '61'))
      assert.isNull(heldLineOf(broken, { pk: '61', order: '61' }))
      assert.isNull(orderPageOf(broken, 100))
      assert.isNull(partFlagsOf(broken, '61'))
    }
  })
})
