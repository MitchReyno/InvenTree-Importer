import { validate, isPlaceholderSku } from '@invimport/contracts'
import { assert, describe, expect, test } from 'vitest'
import type { HeldOrder } from '#/inventory/order-reads.ts'
import { EXISTING_PART, id, part } from '#test/support/effects-run-plan.ts'
import { HELD_SUPPLIER_PART, ORDER_SUPPLIER } from '#test/support/order-plan.ts'
import {
  held,
  heldLine,
  heldOrder,
  lineKey,
  orderInput,
  otherLot,
  plannedOrderSteps,
  requestedLot,
  type OrderRound,
} from '#test/support/order-round.ts'
import { existingPartChangeKey } from '#/execution/effects/existing-part-changes.ts'
import { planOrder } from './order-planner.ts'

const [LOT_1, LOT_2] = [id(101), id(102)]
const second = { lots: [requestedLot(2)] }

/** Plans the round, checking everything it says and any plan it makes against their contracts. */
function plan(round: OrderRound = {}) {
  const input = orderInput(round)
  const outcome = planOrder(input)
  for (const item of outcome.issues) {
    validate('ManualIssue', item)
  }
  if (outcome.preview) {
    validate('ManualOrderPlan', outcome.preview)
  }
  const { order, preview } = outcome
  const steps = order ? plannedOrderSteps(input, { ...outcome, order }) : []
  return {
    ...outcome,
    order,
    codes: outcome.issues.map(({ code, lot_id: lotId }) => [code, lotId]),
    said: outcome.issues.map(({ message }) => message).join('\n'),
    warned: preview?.warnings.map(({ code, lot_id: lotId }) => [code, lotId]) ?? [],
    lines: order?.lots.map(({ line }) => line) ?? [],
    kinds: steps.map(({ kind }) => kind).filter((kind) => kind.includes('order')),
  }
}

const refusedOn = (code: string, lot: string | null, round: OrderRound) =>
  assert.deepEqual(plan(round).codes, [[code, lot]])

describe('order-planner', () => {
  test('a first round makes one order with a line for each lot, issues it and completes it', () => {
    const { kinds, warned, preview, order } = plan()
    assert.deepEqual(kinds, [
      'create_order',
      'create_order_line',
      'create_order_line',
      'issue_order',
      'complete_order',
    ])
    assert.isEmpty(warned)
    assert.strictEqual(order?.status, 'new')
    assert.isNull(preview!.existing)
    assert.deepEqual(preview!.finishes, { offered: true, chosen: true, outstanding: [] })
    assert.deepEqual(
      preview!.lots.map(({ added, line }) => [added, line?.state, line?.supplier_part.pk]),
      [
        ['received', 'new', null],
        ['received', 'new', HELD_SUPPLIER_PART],
      ],
    )
  })

  test('an order that only links is never issued or finished', () => {
    const { kinds, preview } = plan({ ask: { receiving: 'link' }, finishes: true })
    assert.deepEqual(kinds, ['create_order', 'create_order_line', 'create_order_line'])
    assert.isFalse(preview!.finishes.offered)
    assert.deepEqual(
      preview!.lots.map(({ added }) => added),
      ['linked', 'linked'],
    )
  })

  test('with the setting off nothing is planned or shown, but a received line still stops its lot', () => {
    const off = { ask: null, reading: { settings: null } }
    expect(plan(off)).toMatchObject({ issues: [], order: null, preview: null })
    const others = [
      { order: heldOrder({ status: 'cancelled' }), lines: [heldLine(2, { received: '1' })] },
    ]
    refusedOn('order_line_received', LOT_2, { ask: null, reading: { settings: null, others } })
  })

  describe('the lines an order already has', () => {
    const withLines = (...lines: ReturnType<typeof heldLine>[]) => ({
      ...second,
      reading: { current: held(lines) },
    })

    test('one equal to the lot is used', () => {
      const { lines, kinds } = plan(withLines(heldLine(2)))
      assert.strictEqual(lines[0]?.row, '82')
      assert.deepEqual(kinds, ['complete_order'])
    })

    for (const [field, fields] of [
      ['quantity', { quantity: '3' }],
      ['price', { price: '1', currency: 'AUD' }],
      ['supplier part', { supplierPart: '6' }],
    ] as const) {
      test(`one with another ${field} stops the lot`, () => {
        const { codes, said } = plan(withLines(heldLine(2, fields)))
        assert.deepEqual(codes, [['order_line_differs', LOT_2]])
        assert.include(said, `another ${field}`)
      })
    }

    test('two for one lot stop it, naming both', () => {
      const { codes, said } = plan(withLines(heldLine(2), heldLine(2, { pk: '90', quantity: '7' })))
      assert.deepEqual(codes, [['order_line_differs', LOT_2]])
      assert.include(said, '2.5 × SKU-9 and 7 × SKU-9')
    })

    test('a lot that now has no supplier part doesn’t leave its line behind unsaid', () => {
      const round = { ...withLines(heldLine(2)), existingPart: { supplierParts: [] } }
      refusedOn('order_line_differs', LOT_2, round)
    })

    for (const added of ['received', 'linked']) {
      test(`anything received on one stops the lot when it would be ${added}`, () => {
        const receiving = added === 'received' ? 'receive' : 'link'
        const round = withLines(heldLine(2, { received: '0.5' }))
        refusedOn('order_line_received', LOT_2, { ...round, ask: { receiving } })
      })
    }

    test('so does anything received for a lot it came from, whatever the order became', () => {
      const lots = [requestedLot(2, { earlierKeys: [lineKey(7)] })]
      const received = [heldLine(7, { received: '2.5' })]
      const current = held(received, { status: 'complete' })
      refusedOn('order_line_received', LOT_2, { lots, reading: { current } })
      const others = [{ order: heldOrder({ status: 'cancelled', pk: '9' }), lines: received }]
      refusedOn('order_line_received', LOT_2, { lots, reading: { others } })
      const offOrder = [{ ...lots[0]!, onOrder: false }]
      refusedOn('order_line_received', LOT_2, { lots: offOrder, reading: { others } })
    })

    test('a received line is the only thing said of its lot', () => {
      refusedOn(
        'order_line_received',
        LOT_2,
        withLines(heldLine(2, { received: '1', quantity: '9' })),
      )
    })

    test('one left from a lot that is gone is named, and keeps the order from being finished', () => {
      const { warned, preview } = plan({
        ...withLines(heldLine(2), heldLine(7)),
        otherLots: [otherLot(7, 'gone')],
        finishes: true,
      })
      assert.deepEqual(warned, [['order_line_left_over', id(107)]])
      assert.deepEqual(preview!.finishes, {
        offered: false,
        chosen: false,
        outstanding: ['2.5 × SKU-9'],
      })
    })

    test('one someone else added keeps it open too, with nothing to warn of', () => {
      const theirs = heldLine(9, { reference: null, sku: null })
      const { warned, preview } = plan(withLines(heldLine(2), theirs))
      assert.isEmpty(warned)
      assert.deepEqual(preview!.finishes.outstanding, ['2.5 × a deleted part number'])
    })
  })

  describe('the order as InvenTree has it', () => {
    const having = (...[lines, order, byTag]: Parameters<typeof held>) => ({
      ...second,
      reading: { current: held(lines, order, byTag) },
    })

    for (const status of ['cancelled', 'lost', 'returned'] as const) {
      test(`one that is ${status} has ended`, () => {
        refusedOn('order_ended', null, having([], { status }))
      })
    }

    test('a deleted one has ended, and one on hold isn’t open', () => {
      refusedOn('order_ended', null, { ...second, reading: { current: { state: 'deleted' } } })
      refusedOn('order_not_open', null, having([], { status: 'on_hold' }))
    })

    test('a pending one is issued before anything is received, and one already placed isn’t', () => {
      const issued = (status: 'pending' | 'placed') =>
        plan(having([], { status })).kinds.includes('issue_order')
      assert.isTrue(issued('pending'))
      assert.isFalse(issued('placed'))
    })

    test('on a complete one the lot is linked with no line, whatever else would stop it', () => {
      const { lines, preview, warned, kinds } = plan({
        ...having([heldLine(2, { quantity: '9' })], { status: 'complete' }),
        operation: { location: null },
        existingPart: { supplierParts: [] },
        ask: { missingSku: 'ask' },
      })
      assert.deepEqual(lines, [null])
      assert.isEmpty(kinds)
      assert.deepEqual(warned, [['order_already_complete', null]])
      assert.strictEqual(preview!.lots[0]!.no_line_because, 'order_complete')
    })

    test('one found by its tag is used and said, unless it isn’t what the batch asks for', () => {
      const { order, warned, kinds, preview } = plan(having([], {}, true))
      assert.isNull(order!.prior)
      assert.isNotNull(order!.create)
      assert.include(kinds, 'create_order')
      assert.deepEqual(warned, [['order_found', null]])
      assert.strictEqual(preview!.existing!.label, 'PO-0012')
      for (const fields of [{ number: 'SO-2' }, { date: '2026-12-02' }, { supplier: '9' }]) {
        refusedOn('order_differs', null, having([], fields, true))
      }
    })

    test('two with the tag can’t be told apart', () => {
      const current = { state: 'several' as const, references: ['PO-0012', 'PO-0013'] }
      const { codes, said } = plan({ ...second, reading: { current } })
      assert.deepEqual(codes, [['order_not_unique', null]])
      assert.include(said, '“PO-0012” and “PO-0013”')
    })

    test('another with the same number stops a new one, unless it has ended', () => {
      const theirs = heldOrder({ pk: '9', reference: 'PO-0009', number: 'so-1' })
      const round = (status: HeldOrder['status']) =>
        plan({ reading: { sameNumber: [{ ...theirs, status }] } })
      assert.deepEqual(round('placed').issues[0]!.existing_order, { pk: '9', label: 'PO-0009' })
      assert.deepEqual(round('complete').codes, [['order_exists', null]])
      for (const ended of ['cancelled', 'lost', 'returned'] as const) {
        assert.isEmpty(round(ended).codes, ended)
      }
    })

    test('a number InvenTree wouldn’t keep, or a responsible person it wants, stops a new one', () => {
      const numbered = (number: string) =>
        plan({ ask: { spec: { supplier: { pk: ORDER_SUPPLIER }, number, date: null } } }).codes
      assert.deepEqual(numbered('9'.repeat(65)), [['order_number_unusable', null]])
      assert.deepEqual(numbered('SO<b>1</b>'), [['order_number_unusable', null]])
      refusedOn('order_needs_responsible', null, { settings: { needsResponsible: true } })
      const later = having([])
      assert.isEmpty(plan({ ...later, settings: { needsResponsible: true } }).codes)
    })

    test('a new order says when it has no number and is dated the day it is made', () => {
      const spec = { supplier: { pk: ORDER_SUPPLIER }, number: null, date: null }
      assert.deepEqual(plan({ ask: { spec } }).warned, [
        ['order_no_number', null],
        ['order_dated_today', null],
      ])
    })
  })

  describe('supplier parts', () => {
    const none = { supplierParts: [] }

    test('a lot whose number its Part lacks is asked about', () => {
      const numbers = { [LOT_2]: { read: ['CUT-1'] } }
      const { codes, said } = plan({ numbers })
      assert.deepEqual(codes, [['order_supplier_part_unclear', LOT_2]])
      assert.include(said, '“CUT-1”')
      assert.include(said, '“SKU-9”')
      refusedOn('order_sku_required', LOT_2, { numbers, existingPart: none })
    })

    test('a lot of a new Part with another number than the planned one is unclear', () => {
      refusedOn('order_supplier_part_unclear', LOT_1, { numbers: { [LOT_1]: { read: ['CUT-1'] } } })
    })

    test('a new Part bought elsewhere has no supplier part on this order', () => {
      const { supplier } = part(id(401), 'New Part', null).spec
      const company = { ...supplier!.company, pk: '73' } as NonNullable<typeof supplier>['company']
      const newPart = { supplier: { company, sku: 'OTHER-1' } }
      const { order, warned } = plan({ newPart })
      assert.isNull(order!.lots[0]!.supplierPart)
      assert.deepEqual(warned, [['order_lot_without_line', LOT_1]])
    })

    test('with none and no number, the setting decides', () => {
      const round = { ...second, existingPart: none }
      const linked = plan(round)
      assert.deepEqual(linked.lines, [null])
      assert.deepEqual(linked.warned, [['order_lot_without_line', LOT_2]])
      assert.strictEqual(linked.preview!.lots[0]!.no_line_because, 'no_supplier_part')
      assert.isFalse(linked.preview!.finishes.offered)
      refusedOn('order_sku_required', LOT_2, { ...round, ask: { missingSku: 'ask' } })
    })

    test('a placeholder is made once for a Part, the same one each time', () => {
      const lots = [requestedLot(1), requestedLot(2, { part: null, partSubjectId: id(401) })]
      const operation = {
        part: null,
        partOperationKey: orderInput().operations[0]!.partOperationKey,
      }
      const made = plan({
        lots,
        operation,
        newPart: { supplier: null },
        ask: { missingSku: 'placeholder' },
      })
      assert.lengthOf(made.order!.placeholders, 1)
      assert.isTrue(isPlaceholderSku(made.order!.placeholders[0]!.sku))
      assert.deepEqual(made.order!.lots[0]!.supplierPart, made.order!.lots[1]!.supplierPart)
      assert.isTrue(made.preview!.lots.every(({ line }) => line?.supplier_part.placeholder))
      assert.isEmpty(made.additions)

      const existing = () => plan({ existingPart: none, ask: { missingSku: 'placeholder' } })
      const [added] = existing().additions
      assert.deepEqual(existing().additions, [added!])
      assert.strictEqual(added!.part, EXISTING_PART)
      assert.isTrue(isPlaceholderSku(added!.sku))
      assert.isEmpty(existing().order!.placeholders)
    })

    test('two proposals for one Part InvenTree has share its placeholder', () => {
      const lots = [1, 2].map((n) => requestedLot(n, { part: EXISTING_PART }))
      assert.notStrictEqual(lots[0]!.partSubjectId, lots[1]!.partSubjectId)
      const { additions, order } = plan({
        lots,
        existingPart: none,
        ask: { missingSku: 'placeholder' },
        operation: { part: EXISTING_PART, partOperationKey: null },
      })
      const target = { operationKey: existingPartChangeKey(additions[0]!) }
      assert.lengthOf(additions, 1)
      assert.deepEqual(
        order!.lots.map(({ supplierPart }) => supplierPart),
        [target, target],
      )
    })

    test('a Part InvenTree doesn’t buy can’t get one', () => {
      const existingPart = { ...none, purchaseable: false }
      const round = { ...second, existingPart }
      refusedOn('part_not_purchaseable', LOT_2, { ...round, ask: { missingSku: 'placeholder' } })
      refusedOn('part_not_purchaseable', LOT_2, { ...round, numbers: { [LOT_2]: { read: ['X'] } } })
      assert.isEmpty(plan(round).codes)
    })
  })

  describe('what receiving needs', () => {
    const priced = (amount: string) => ({
      operation: { details: { purchase_price: amount, purchase_price_currency: 'AUD' } },
    })

    const receiveOnly: [string, OrderRound][] = [
      ['receive_needs_location', { operation: { location: null } }],
      ['receive_virtual_part', { existingPart: { virtual: true } }],
      ['order_converts_currency', { ...priced('1.5'), settings: { convertsCurrency: true } }],
    ]
    for (const [code, round] of receiveOnly) {
      test(`${code} stops a lot that would be received, not one only linked`, () => {
        refusedOn(code, LOT_2, { ...second, ...round })
        assert.isEmpty(plan({ ...second, ...round, ask: { receiving: 'link' } }).codes)
        // One with no line is linked in either case.
        const existingPart = { ...round.existingPart, supplierParts: [] }
        assert.isEmpty(plan({ ...second, ...round, existingPart }).codes)
      })
    }

    test('a price in InvenTree’s own currency isn’t converted', () => {
      const settings = { convertsCurrency: true, defaultCurrency: 'AUD' }
      assert.isEmpty(plan({ ...second, ...priced('1.5'), settings }).codes)
      assert.isEmpty(
        plan({ ...second, ...priced('0'), settings: { convertsCurrency: true } }).codes,
      )
    })

    test('a price of zero and the supplier part’s packaging are said before approval', () => {
      const packed = {
        supplierParts: [{ pk: HELD_SUPPLIER_PART, sku: 'SKU-9', pack: '1', packaging: 'Reel' }],
      }
      const round = { ...second, ...priced('0'), existingPart: packed }
      const { warned, order } = plan(round)
      assert.deepEqual(warned, [
        ['order_zero_price_dropped', LOT_2],
        ['order_uses_part_packaging', LOT_2],
      ])
      assert.strictEqual(order!.lots[0]!.packaging, 'Reel')
      const own = { operation: { details: { packaging: 'Tube' } } }
      assert.isNull(plan({ ...round, ...own }).order!.lots[0]!.packaging)
    })

    test('a line is in the supplier part’s packs, or stops when they don’t fit', () => {
      const packs = (pack: string) => ({
        ...second,
        operation: { quantity: '100', details: priced('0.02').operation.details },
        existingPart: {
          supplierParts: [{ pk: HELD_SUPPLIER_PART, sku: 'SKU-9', pack, packaging: null }],
        },
      })
      expect(plan(packs('50')).preview!.lots[0]!.line).toMatchObject({
        packs: '2',
        pack_size: '50',
        price: { amount: '1', currency: 'AUD' },
      })
      const { codes, said } = plan(packs('30'))
      assert.deepEqual(codes, [['order_pack_mismatch', LOT_2]])
      assert.include(said, 'packs of 30')
    })
  })

  describe('finishing', () => {
    test('it starts chosen only when nothing is left to add, and the operator decides', () => {
      const chosen = (round: OrderRound) => plan(round).preview!.finishes.chosen
      assert.isTrue(chosen({}))
      assert.isTrue(chosen({ otherLots: [otherLot(7, 'gone'), otherLot(8, 'added')] }))
      assert.isFalse(chosen({ otherLots: [otherLot(7)] }))
      assert.isTrue(chosen({ otherLots: [otherLot(7)], finishes: true }))
      assert.isFalse(chosen({ finishes: false }))
    })

    test('an order InvenTree would complete by itself is warned of unless the round completes it', () => {
      const settings = { autoComplete: true }
      const round = { settings, otherLots: [otherLot(7), otherLot(8)] }
      const { warned, preview, order } = plan(round)
      assert.deepEqual(warned, [['order_closes_early', null]])
      assert.include(preview!.warnings[0]!.message, '“Lot 7” and “Lot 8”')
      assert.isTrue(order!.autoComplete)
      assert.isEmpty(plan({ settings }).warned)
      const open = plan({ settings, finishes: false })
      assert.deepEqual(open.warned, [['order_closes_early', null]])
      assert.match(open.preview!.warnings[0]!.message, /after this round\. To keep it open/)
      assert.isEmpty(plan({ ...round, finishes: true }).warned)
      assert.isEmpty(plan({ ...round, ask: { receiving: 'link' } }).warned)
      // Another line still outstanding keeps it open.
      const current = held([heldLine(7)])
      assert.isEmpty(plan({ ...round, ...second, reading: { current } }).warned)
    })
  })

  describe('lots from another supplier', () => {
    test('one is left off the order and named', () => {
      const lots = [requestedLot(1), requestedLot(2, { onOrder: false })]
      const { order, warned, preview } = plan({ lots })
      assert.deepEqual(
        order!.lots.map(({ stockOperationKey }) => stockOperationKey),
        [LOT_1],
      )
      assert.deepEqual(warned, [['order_other_supplier', LOT_2]])
      assert.strictEqual(preview!.lots[1]!.added, 'off_order')
    })

    test('with none on the order, the plan has none and nothing about the order stops them', () => {
      const lots = [requestedLot(2, { onOrder: false })]
      const reading = { settings: null, current: { state: 'none' as const } }
      const { codes, order, warned, preview } = plan({
        lots,
        reading,
        ask: { spec: { supplier: { pk: '72' }, number: null, date: null } },
      })
      assert.isEmpty(codes)
      assert.isNull(order)
      assert.deepEqual(warned, [['order_other_supplier', LOT_2]])
      assert.isNotNull(preview)
    })
  })

  test('messages stay within their limit, however long the names', () => {
    const long = 'W'.repeat(256)
    const round: OrderRound = {
      ask: { supplierLabel: long, missingSku: 'ask' },
      numbers: { [LOT_2]: { read: [long, `${long}2`, `${long}3`] } },
      otherLots: [otherLot(7, 'gone')].map((lot) => ({ ...lot, label: long })),
      reading: { current: held([heldLine(7, { sku: long })], { reference: long }) },
    }
    assert.deepEqual(plan(round).codes, [['order_supplier_part_unclear', LOT_2]])
    assert.deepEqual(plan({ ...round, numbers: {} }).warned, [['order_line_left_over', id(107)]])
  })
})
