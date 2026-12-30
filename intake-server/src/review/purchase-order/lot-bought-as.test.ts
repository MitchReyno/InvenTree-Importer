import { validate, type LotBoughtAsDto } from '@invimport/contracts'
import { assert, describe, test } from 'vitest'
import type { CompanyBinding } from '#/execution/effects/effects-plan.ts'
import type { HeldSupplierPart } from '#/inventory/order-reads.ts'
import { EXISTING_PART, id } from '#test/support/effects-run-plan.ts'
import { ORDER_SUPPLIER } from '#test/support/order-plan.ts'
import { pick, seededRandom } from '#test/support/seeded-sequence.ts'
import { orderInput, requestedLot, type OrderRound } from '#test/support/order-round.ts'
import { supplierBinding } from '#test/support/new-supplier.ts'
import { lotBoughtAs } from './lot-bought-as.ts'
import { supplierPartOf } from './lot-supplier-part.ts'
import type { LotNumbers } from './order-facts.ts'

const reel = { pk: '3002', sku: 'A-REEL', pack: '2500', packaging: 'Reel' }
const madeUp = { pk: '3003', sku: 'NO-SKU-1A2B3C4D', pack: '1', packaging: null }

/** The code a preparation refuses each outcome with. `none` is by the batch's setting. */
const REFUSED: Record<string, string> = {
  unclear: 'order_supplier_part_unclear',
  gone: 'order_supplier_part_unclear',
  missing: 'order_sku_required',
  ask: 'order_sku_required',
  not_purchaseable: 'part_not_purchaseable',
}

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
    const { basis, options, outcome, chosen } = told(2, { held: [reel, madeUp] })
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
        number: madeUp.sku,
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
    assert.deepInclude(told(2, { held: [reel, madeUp], numbers: { chosen } }), {
      outcome: 'found',
      found: chosen,
      chosen,
    })
    const gone = told(2, { held: [madeUp], numbers: { chosen } })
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

  test('Records says what a preparation of every lot of the Part does', () => {
    for (let seed = 1; seed <= 400; seed += 1) {
      const next = seededRandom(seed)
      const some = <T>(values: T[]) => values.filter(() => next() < 0.4)
      const made = next() < 0.3
      // The first lot's new Part, or that Part once a round has made it, or another InvenTree has.
      const lot = made ? requestedLot(1, { part: EXISTING_PART }) : requestedLot(pick(next, [1, 2]))
      const newPart = next() < 0.5 ? { supplier: null } : {}
      const isNew = lot.partSubjectId === id(401)
      // A new Part's own number is the only one it can have confirmed.
      const named = isNew ? (orderInput({ newPart }).parts[0]!.spec.supplier?.sku ?? null) : 'A-1'
      // A supplier this plan makes, of which InvenTree has no supplier parts.
      const drafted = !isNew && next() < 0.2 ? supplierBinding() : null
      const numbers = {
        confirmed: named === null ? [] : some([named]),
        read: some(['a-1', 'B-1', 'A-REEL']),
        ...pick(next, [
          {},
          {},
          { chosen: { pk: '3002' } },
          { chosen: { number: 'A-1' } },
          { chosen: { no_number: true as const } },
        ]),
      }
      const own = isNew ? [] : numbers.confirmed
      const purchaseable = lot.part === null || next() < 0.8
      // Before it plans the order, a preparation refuses two numbers for one Part, and a lot that
      // adds one to a Part InvenTree doesn't buy.
      const others =
        lot.part === null || !purchaseable ? [] : own.length ? some(own) : some(['A-2'])
      const supplierParts =
        purchaseable && lot.part !== null && !drafted ? some([reel, madeUp]) : []
      const missingSku = pick(next, ['link', 'ask', 'placeholder'] as const)

      const added = supplierParts.length ? [] : [...new Set([...own, ...others])]
      const input = orderInput({
        ask: {
          missingSku,
          ...(drafted && {
            supplierPk: null,
            spec: { supplier: { draftId: drafted.draftId }, number: null, date: null },
          }),
        },
        lots: [lot],
        existingPart: { purchaseable, supplierParts },
        newPart,
        numbers: { [lot.lotId]: numbers },
        changes: added.map((sku) => ({
          kind: 'add_supplier_part',
          partSubjectId: lot.partSubjectId,
          part: EXISTING_PART,
          supplier: drafted ? { draftId: drafted.draftId } : ORDER_SUPPLIER,
          sku,
          manufacturerPart: null,
          expected: { row: null },
        })),
      })
      const ask = input.request.ask!
      const parts = input.parts.filter(({ subjectId }) => subjectId === lot.partSubjectId)
      const companies = drafted ? [drafted] : []
      const said = lotBoughtAs(
        { ask, lot, parts, companies, numbers, others },
        { purchaseable, supplierParts },
      )
      validate('LotBoughtAs', said)
      assert(said.state === 'read')
      const does = supplierPartOf(lot, ask, { ...input, parts, companies })

      const failed = `seed ${seed}: ${JSON.stringify({ lot, newPart, drafted, numbers, others, purchaseable, supplierParts, missingSku })}`
      if ('issue' in does) {
        const code = said.outcome === 'none' ? missingSku : said.outcome
        assert.strictEqual(REFUSED[code], does.issue.code, failed)
      } else if (does.part === null || does.part.placeholder) {
        assert.strictEqual(said.outcome, 'none', failed)
      } else {
        const { target, sku } = does.part
        const found = 'pk' in target ? { pk: target.pk } : { number: sku }
        assert.deepEqual(said.found, found, failed)
      }
    }
  })

  test('another lot can’t add to a Part InvenTree doesn’t buy, so the batch’s setting decides', () => {
    const refused = told(2, { others: ['M-REEL'], purchaseable: false })
    assert.deepInclude(refused, { outcome: 'none', options: [] })
  })
})
