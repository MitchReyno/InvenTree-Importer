import type { CaptureSettingsIntentDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { DRAFTED_SUPPLIER, NEW_SUPPLIER, orderBatch } from '#test/support/order-batch.ts'
import { changedOrderFields, leavesOrder, refusedNumber, takesOrder } from './order-settings.ts'

const settings = (fields: Partial<CaptureSettingsIntentDto> = {}) =>
  orderBatch(fields).settings_intent!.value
const ON = settings()
const order = ON.purchase_order!
const OFF = settings({ purchase_order: { ...order, enabled: false } })
const ANOTHER = settings({ purchase_order: { ...order, draft_id: testId('d', 9) } })
const { purchase_order: _order, ...NEVER } = ON
const numbered = (value: string) =>
  settings({ order: { ...ON.order, reference: { mode: 'manual', value } } })
const changed = (was: CaptureSettingsIntentDto, now: CaptureSettingsIntentDto) =>
  changedOrderFields({ intent: was, drafts: [] }, { intent: now, drafts: [] })

describe('order-settings', () => {
  test('an order is left by turning it off or naming another, and taken by the reverse', () => {
    const saves = [
      [undefined, ON, false, true],
      [NEVER, ON, false, true],
      [OFF, ON, false, true],
      [ON, ON, false, false],
      [ON, OFF, true, false],
      [ON, NEVER, true, false],
      [ON, ANOTHER, true, true],
      [OFF, NEVER, false, false],
    ] as const
    for (const [was, now, leaves, takes] of saves) {
      assert.deepEqual([leavesOrder(was, now), takesOrder(was, now)], [leaves, takes])
    }
  })

  test('how lots are received or numbered is no part of what an order is made with', () => {
    const linked = { ...order, receiving: 'link', missing_sku: 'placeholder' } as const
    assert.isEmpty(changed(ON, settings({ purchase_order: linked })))
    // InvenTree trims a number, so spaces make no other order.
    assert.isEmpty(changed(numbered('SO-1'), numbered(' SO-1 ')))
  })

  test('another supplier, number or date is named', () => {
    const now = settings({
      supplier: DRAFTED_SUPPLIER,
      order: {
        reference: { mode: 'manual', value: 'SO-1' },
        purchase_date: { mode: 'manual', value: '2026-12-01' },
      },
    })
    assert.deepEqual(changed(ON, now), ['supplier', 'order_number', 'purchase_date'])
    const none = settings({ supplier: { absent: true, selection: { mode: 'unset' } } })
    assert.deepEqual(changed(ON, none), ['supplier'])
  })

  test('a new supplier renamed is another supplier, and otherwise edited is the same one', () => {
    const intent = settings({ supplier: DRAFTED_SUPPLIER })
    const draft = { name: 'Rockby', description: '', also_manufacturer: false, logo: null }
    const edited = (value: Partial<typeof draft>) => ({
      intent,
      drafts: [{ draft_id: NEW_SUPPLIER, value: { ...draft, ...value } }],
    })
    const was = edited({})
    assert.isEmpty(changedOrderFields(was, edited({ description: 'Surplus' })))
    assert.isEmpty(changedOrderFields(was, edited({ name: 'Rockby ' })))
    assert.deepEqual(changedOrderFields(was, edited({ name: 'Another' })), ['supplier'])
  })

  test('a number longer than InvenTree keeps is refused, unless the batch had it', () => {
    const [long, longer] = [numbered('é'.repeat(64)), numbered('é'.repeat(65))]
    assert.isFalse(refusedNumber(undefined, long))
    assert.isTrue(refusedNumber(undefined, longer))
    assert.isTrue(refusedNumber(ON, longer))
    assert.isFalse(refusedNumber(longer, longer))
  })
})
