import { assert, describe, test } from 'vitest'
import { deployedPartChanges, saysChange } from './records-part-changes.ts'
import type { BatchRecordDto } from './records.ts'

type Change = NonNullable<BatchRecordDto['part_changes']>[number]

const LOT = '00000000-0000-4000-8000-000000000001'
const PROPOSAL = '00000000-0000-4000-8000-000000000002'
const owned = { lot_id: LOT, part_pk: '144', detail: 'Compare it first.' }
const offer: Change = {
  ...owned,
  kind: 'parameter',
  label: 'Tolerance',
  template_pk: '11',
  state: 'needs_confirmation',
  proposed: { value: '1%', proposal_id: PROPOSAL },
}
const maker: Change = {
  ...owned,
  kind: 'manufacturer_part',
  label: 'Manufacturer part',
  state: 'needs_confirmation',
  proposed: { value: 'MPN-1', company: 'Yageo', proposal_id: PROPOSAL },
}
const confirmed: Change = {
  ...offer,
  state: 'ready',
  confirmed: {
    value: '1%',
    source: { kind: 'operator' },
    expected: { row_pk: '5501', data: '5%' },
  },
}

describe('records-part-changes', () => {
  test('confirmed changes come first, so the most a plan holds never hides one', () => {
    const many = Array.from({ length: 300 }, () => offer)
    const { changes } = deployedPartChanges([...many, confirmed], true)
    assert.lengthOf(changes, 300)
    assert.strictEqual(changes[0]!.state, 'ready')
  })

  test('a deployment that can’t make them says so once a value, and keeps what was confirmed', () => {
    const { changes, unsupported } = deployedPartChanges([offer, offer, maker, confirmed], false)
    assert.deepEqual(
      changes.map(({ state }) => state),
      ['confirmed_unavailable'],
    )
    // The maker is listed with Research's other values for the Part.
    assert.deepEqual(
      unsupported.map(({ field, value }) => [field, value]),
      [['parameter', 'Tolerance: 1%']],
    )
  })

  test('a value to fill isn’t also listed as unsupported, unless nothing offers it', () => {
    const fill = { ...owned, kind: 'parameter', label: 'Tolerance', template_pk: '11' }
    const given = { template: { pk: '11' }, name: 'Tolerance', value: '1%' }
    const record = (fields: object) =>
      ({ fills: [{ ...fill, ...fields }] }) as unknown as BatchRecordDto
    const { proposed } = offer
    assert.isTrue(saysChange(record({ proposed }), 'parameters.0', given))
    assert.isFalse(saysChange(record({ proposed }), 'parameters.0', { ...given, value: '2%' }))
    // One to check again has only what was confirmed.
    assert.isFalse(saysChange(record({ state: 'needs_recheck' }), 'parameters.0', given))
  })

  test('a value offered as a change isn’t also listed as unsupported', () => {
    const record = { part_changes: [offer, maker] } as unknown as BatchRecordDto
    const given = { template: { pk: '11' }, name: 'Tolerance', value: '1%' }
    assert.isTrue(saysChange(record, 'parameters.0', given))
    assert.isTrue(saysChange(record, 'manufacturer', undefined))
    assert.isFalse(saysChange(record, 'parameters.0', { ...given, value: '2%' }))
    assert.isFalse(saysChange(record, 'parameters.0', { ...given, template: null }))
    assert.isFalse(saysChange({} as BatchRecordDto, 'manufacturer', undefined))
  })
})
