import { assert, describe, test } from 'vitest'
import { id, part } from '#test/support/effects-run-plan.ts'
import { boughtAsBasis, givenNumbers, lotNumbers, type NumberSources } from './order-numbers.ts'

const supplier = {
  spec: { supplier: { pk: '72' }, number: null, date: null },
  supplierPk: '72',
  supplierLabel: 'Mouser Electronics',
}
const numbers = (sources: Partial<NumberSources>, asked: typeof supplier | object = supplier) =>
  lotNumbers({ given: [], shared: false, read: [], ...sources }, { ...supplier, ...asked })
const sku = (value: string, whose: object = {}) => ({ kind: 'sku' as const, sku: value, ...whose })

describe('order-numbers', () => {
  test('a number read from a lot counts unless it is known to be another supplier’s', () => {
    const read = [
      sku('A-1'),
      sku('a-1'),
      sku('B-2', { house_number: true }),
      sku('C-3', { supplier: 'Mouser' }),
      sku('D-4', { supplier: 'Rockby' }),
      sku('E-5', { supplier_pk: '72', supplier: 'Renamed' }),
      sku('F-6', { supplier_pk: '9' }),
      { kind: 'mpn' as const, mpn: 'BAV99' },
    ]
    assert.deepEqual(numbers({ read }), {
      confirmed: [],
      read: ['a-1', 'B-2', 'C-3', 'E-5'],
    })
  })

  test('one that Records gives another supplier isn’t this one’s', () => {
    const given = [{ company: { pk: '9' }, sku: 'R 55' }]
    assert.deepEqual(numbers({ given, read: [sku('r55'), sku('A-1')] }).read, ['A-1'])
    // Nor is the order's own dropped because the label shows it.
    const own = [{ company: { pk: '72' }, sku: 'A-1' }]
    assert.deepEqual(numbers({ given: own, read: [sku('A-1')] }), {
      confirmed: ['A-1'],
      read: ['A-1'],
    })
  })

  test('a number confirmed for a new supplier counts before and after it is made', () => {
    const given = [{ company: { draft_id: id(3) }, sku: 'A-1' }]
    const drafted = { spec: { ...supplier.spec, supplier: { draftId: id(3) } } }
    assert.deepEqual(numbers({ given }, { ...drafted, supplierPk: null }).confirmed, ['A-1'])
    assert.deepEqual(numbers({ given }, drafted).confirmed, ['A-1'])
    assert.isEmpty(numbers({ given }).confirmed)
  })

  test('the number of a Part several lots share is no lot’s own', () => {
    const given = [{ company: { pk: '72' }, sku: 'A-1' }]
    assert.isEmpty(numbers({ given, shared: true }).confirmed)
  })

  test('Records gives a new Part’s number, and those added to one InvenTree has', () => {
    const { spec } = part(id(401), 'New Part', null)
    const added = [
      { role: 'manufacturer' as const, company: { pk: '5' }, name: 'Acme', number: 'M-1' },
      { role: 'supplier' as const, company: { pk: '9' }, name: 'Rockby', number: 'R-1' },
    ]
    assert.deepEqual(givenNumbers({ spec }, added), [
      { company: { pk: '72' }, sku: spec.supplier!.sku },
      { company: { pk: '9' }, sku: 'R-1' },
    ])
    const company = { draft_id: id(3) }
    const drafted = { ...spec, supplier: { company, sku: 'N-1' } } as typeof spec
    assert.deepEqual(givenNumbers({ spec: drafted }, []), [{ company, sku: 'N-1' }])
    assert.isEmpty(givenNumbers(undefined, []))
  })

  test('a choice is made for the lot’s Part, the supplier as the batch names it, and its numbers', () => {
    const own = { confirmed: ['A-1'], read: ['CUT-1'] }
    const lot = { part: '81', partSubjectId: id(401) }
    assert.deepEqual(boughtAsBasis(lot, [], own, supplier), {
      part: { pk: '81' },
      supplier: { pk: '72' },
      numbers: ['A-1'],
    })
    // The same before and after a round makes them, so the choice still counts.
    const drafted = { spec: { ...supplier.spec, supplier: { draftId: id(3) } } }
    const made = [{ subjectId: id(401) }]
    assert.deepEqual(boughtAsBasis(lot, made, { ...own, confirmed: [] }, drafted), {
      part: { part_subject_id: id(401) },
      supplier: { draft_id: id(3) },
      numbers: ['CUT-1'],
    })
  })
})
