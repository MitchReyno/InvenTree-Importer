import { validate, type LotBoughtAsDto } from '@invimport/contracts'
import { assert, describe, test } from 'vitest'
import type { CompanyBinding } from '#/execution/effects/effects-plan.ts'
import type { HeldSupplierPart } from '#/inventory/order-reads.ts'
import { EXISTING_PART, id } from '#test/support/effects-run-plan.ts'
import { orderInput, requestedLot, type OrderRound } from '#test/support/order-round.ts'
import { supplierBinding } from '#test/support/new-supplier.ts'
import { lotBoughtAs } from './lot-bought-as.ts'
import type { LotNumbers } from './order-facts.ts'

const reel = { pk: '3002', sku: 'A-REEL', pack: '2500', packaging: 'Reel' }
const made = { pk: '3003', sku: 'NO-SKU-1A2B3C4D', pack: '1', packaging: null }

interface Told extends Pick<OrderRound, 'ask'> {
  companies?: CompanyBinding[]
  held?: HeldSupplierPart[]
  numbers?: Partial<LotNumbers>
  others?: string[]
  purchaseable?: boolean
}

/** What Records is told of lot 1, on a new Part, or lot 2, on one InvenTree has. */
function told(
  n: 1 | 2,
  { held = [], numbers, others = [], purchaseable = true, ask, companies = [] }: Told = {},
) {
  const lot = requestedLot(n)
  const { request, parts } = orderInput({ lots: [lot], ask })
  const used = parts.filter(({ subjectId }) => subjectId === lot.partSubjectId)
  const asked = { ask: request.ask!, lot, parts: used, companies, others }
  const value = lotBoughtAs(
    { ...asked, numbers: { confirmed: [], read: [], ...numbers } },
    { purchaseable, supplierParts: held },
  )
  validate('LotBoughtAs', value)
  return value as Extract<LotBoughtAsDto, { state: 'read' }>
}

describe('lot-bought-as', () => {
  test('InvenTree’s supplier parts are offered with their packs, and a made-up one as such', () => {
    const { basis, options, outcome, chosen } = told(2, { held: [reel, made] })
    assert.deepEqual(options, [
      {
        choice: { pk: '3002' },
        number: 'A-REEL',
        pack_size: '2500',
        placeholder: false,
        from_other_lot: false,
      },
      {
        choice: { pk: '3003' },
        number: made.sku,
        pack_size: '1',
        placeholder: true,
        from_other_lot: false,
      },
    ])
    assert.deepEqual([outcome, chosen], ['unclear', null])
    assert.deepEqual(basis.part, { pk: EXISTING_PART })
  })

  test('a confirmed number is offered only while InvenTree has none from the supplier', () => {
    const numbers = { confirmed: ['A-1'] }
    const planned = told(2, { numbers })
    assert.deepEqual(planned.found, { number: 'A-1' })
    assert.lengthOf(planned.options, 1)
    const both = told(2, { numbers, held: [reel] })
    assert.deepEqual(
      both.options.map(({ choice }) => choice),
      [{ pk: '3002' }],
    )
    assert.strictEqual(both.outcome, 'unclear')
  })

  test('what the batch adds is named by its number, from a new supplier too', () => {
    const isNew = told(1)
    assert.deepEqual(isNew.basis.part, { part_subject_id: id(401) })
    assert.deepEqual(isNew.found, { number: isNew.options[0]!.number })
    const supplier = supplierBinding()
    const spec = { supplier: { draftId: supplier.draftId }, number: null, date: null }
    const drafted = told(2, {
      ask: { spec, supplierPk: null },
      companies: [supplier],
      numbers: { confirmed: ['A-1'] },
    })
    assert.deepEqual(drafted.basis.supplier, { draft_id: supplier.draftId })
    assert.deepEqual(drafted.found, { number: 'A-1' })
  })

  test('what was chosen is said, and settles it while it is still there', () => {
    const chosen = { pk: '3002' }
    assert.deepInclude(told(2, { held: [reel, made], numbers: { chosen } }), {
      outcome: 'found',
      found: chosen,
      chosen,
    })
    const gone = told(2, { held: [made], numbers: { chosen } })
    assert.deepInclude(gone, { outcome: 'gone', found: null, chosen })
    assert.strictEqual(told(2, { numbers: { read: ['X'] } }).outcome, 'missing')
    assert.strictEqual(told(2).outcome, 'none')
  })

  test('what another lot adds to the Part is offered, as only that lot’s to add', () => {
    const others = ['M-REEL']
    const [added] = told(2, { others }).options
    assert.deepInclude(added, { choice: { number: 'M-REEL' }, from_other_lot: true })
    const outcome = (more: Told) => told(2, { others, ...more }).outcome
    assert.strictEqual(outcome({}), 'found')
    assert.strictEqual(outcome({ numbers: { read: ['M-CT'] } }), 'unclear')
    assert.strictEqual(outcome({ others: ['M-REEL', 'M-CT'] }), 'unclear')
    // One of its own, or one InvenTree has, leaves nothing for another lot to add.
    for (const more of [{ numbers: { confirmed: ['M-CT'] } }, { held: [reel] }]) {
      const { options } = told(2, { others, ...more })
      assert.deepEqual(
        options.map((option) => option.from_other_lot),
        [false],
      )
    }
    assert.lengthOf(told(1, { others }).options, 1)
  })

  test('a Part InvenTree doesn’t buy is said to be one', () => {
    assert.isFalse(told(2, { purchaseable: false }).purchaseable)
    assert.isTrue(told(2).purchaseable)
  })
})
