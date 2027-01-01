import { assert, describe, test } from 'vitest'
import { orderLot, orderOf, orderPlan } from '#test/support/order-plan.ts'
import type { SupportedConflictReason } from '#/execution/schema.ts'
import {
  changesPlan,
  manufacturerPartAddition,
  parameterChange,
  supplierPartAddition,
} from '#test/support/existing-part-changes.ts'
import { DRAFTS } from '#test/support/catalogue-plan.ts'
import { EXISTING_PART } from '#test/support/effects-run-plan.ts'
import { catalogueCreateKey, type CreatedPk } from './catalogue-plan.ts'
import { existingPartChangeKey, type ExistingPartChange } from './existing-part-changes.ts'
import { existingRecord } from './existing-record.ts'

const bytes = (value: unknown) => Buffer.from(JSON.stringify(value))
const list = (rows: unknown[], count = rows.length) => bytes({ count, results: rows })

const maker = (pk: number, MPN: string | null, manufacturer = 71) => ({
  pk,
  part: Number(EXISTING_PART),
  MPN,
  manufacturer,
  manufacturer_detail: { name: 'Intel' },
  part_detail: { pk: Number(EXISTING_PART), name: 'Part', IPN: '', image: null },
})
const supplier = (pk: number, SKU: string) => ({
  pk,
  part: Number(EXISTING_PART),
  SKU,
  supplier: 72,
  supplier_detail: { name: 'DigiKey' },
  part_detail: { pk: Number(EXISTING_PART), name: 'Part', IPN: '', image: null },
})

function named(
  change: ExistingPartChange,
  reason: SupportedConflictReason,
  responseBytes: Buffer | null,
  attributed: CreatedPk = () => null,
) {
  const { plan } = changesPlan([change])
  const conflict = { reason, responseBytes }
  return existingRecord(plan, existingPartChangeKey(change), conflict, attributed)
}

describe('existing-record', () => {
  test('names the value found where another was expected', () => {
    const change = parameterChange()
    const found = list([
      {
        pk: Number(change.expected.row),
        template: Number(change.template),
        model_type: 'part.part',
        model_id: Number(EXISTING_PART),
        data: '9 kΩ',
      },
    ])
    assert.deepEqual(named(change, 'existing_value_changed', found), {
      pk: change.expected.row,
      value: '9 kΩ',
    })
    assert.isNull(named(change, 'part_locked', found))
    assert.isNull(named(change, 'existing_value_changed', null))
  })

  test('names the company part with the same number first, then the oldest', () => {
    const own = manufacturerPartAddition()
    const reply = (...rows: unknown[]) => named(own, 'manufacturer_part_present', list(rows))
    assert.deepEqual(reply(maker(100, 'B'), maker(9, 'A')), { pk: '9', value: 'A' })
    assert.deepEqual(reply(maker(9, 'A'), maker(100, 'MPN-1')), { pk: '100', value: 'MPN-1' })
    assert.deepEqual(reply(maker(9, null)), { pk: '9', value: null })
    const sold = list([supplier(4, 'SKU-9')])
    assert.deepEqual(named(supplierPartAddition(), 'supplier_part_present', sold), {
      pk: '4',
      value: 'SKU-9',
    })
  })

  test('a drafted maker is looked up by the PK its create got', () => {
    const change = manufacturerPartAddition({ company: { draftId: DRAFTS.acme.draftId } })
    const reply = list([maker(9, 'A', 610)])
    const made = (key: string) => (key === catalogueCreateKey(DRAFTS.acme) ? '610' : null)
    assert.deepEqual(named(change, 'manufacturer_part_present', reply, made), {
      pk: '9',
      value: 'A',
    })
    assert.isNull(named(change, 'manufacturer_part_present', reply))
  })

  test('names the status someone moved an order to', () => {
    const { plan } = orderPlan(orderOf({ lots: [orderLot(2)] }))
    const found = (body: object) => {
      const conflict = { reason: 'order_status_changed', responseBytes: bytes(body) } as const
      return existingRecord(plan, orderLot(2).stockOperationKey, conflict, () => null)
    }
    assert.deepEqual(found({ pk: 61, status_text: 'Cancelled' }), { pk: '61', value: 'Cancelled' })
    assert.deepEqual(found({ pk: 61 }), { pk: '61', value: null })
  })
})
