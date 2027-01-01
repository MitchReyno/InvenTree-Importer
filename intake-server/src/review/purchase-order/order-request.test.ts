import type { CaptureSnapshotDto, ManualEffectDto } from '@invimport/contracts'
import { captureSnapshot, testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import {
  DRAFTED_SUPPLIER,
  EXISTING_SUPPLIER,
  NEW_SUPPLIER,
  ORDER_BATCH_DRAFT,
  SAVED,
  lotSupplier,
  orderBatch,
  orderBatchLot,
} from '#test/support/order-batch.ts'
import { EMPTY_REVIEW_CONTEXT } from '#/capture/review-context.service.ts'
import type { CompanyBinding } from '#/execution/effects/effects-plan.ts'
import { contributionBarcode } from '#/execution/plan.ts'
import { orderLineKey } from '#/inventory/order-requests.ts'
import type { OrderAsk } from './order-facts.ts'
import {
  askedOrder,
  orderDescription,
  orderNoteIssues,
  otherLots,
  requestedLots,
} from './order-request.ts'

const asked = (snapshot: CaptureSnapshotDto, companies: CompanyBinding[] = []) =>
  askedOrder(snapshot, companies) as Omit<OrderAsk, 'prior'>

describe('order-request', () => {
  describe('the order a batch asks for', () => {
    test('there is none until the setting is turned on', () => {
      assert.isNull(askedOrder(captureSnapshot(), []))
      const { purchase_order: _never, ...without } = orderBatch().settings_intent!.value
      const { settings_intent: intent } = orderBatch()
      assert.isNull(
        askedOrder(orderBatch({}, { settings_intent: { ...intent!, value: without } }), []),
      )
      const off = { ...orderBatch().settings_intent!.value.purchase_order!, enabled: false }
      assert.isNull(askedOrder(orderBatch({ purchase_order: off }), []))
    })

    test('Auto and None send no number, date, currency or note', () => {
      assert.deepEqual(asked(orderBatch()), {
        draftId: ORDER_BATCH_DRAFT,
        spec: { supplier: { pk: '72' }, number: null, date: null },
        supplierLabel: 'Mouser',
        supplierPk: '72',
        description: 'Bench Intake: Two bags',
        currency: null,
        note: null,
        receiving: 'receive',
        missingSku: 'ask',
      })
      const none = { reference: { mode: 'none' }, purchase_date: { mode: 'none' } } as const
      assert.deepInclude(asked(orderBatch({ order: none })).spec, { number: null, date: null })
    })

    test('what was typed is asked for as InvenTree stores it', () => {
      const order = {
        reference: { mode: 'manual', value: ' SO\u00a01 ' },
        purchase_date: { mode: 'manual', value: '2026-12-01' },
      } as const
      const note = {
        scope: 'order' as const,
        text: 'Paid\tby card ',
        ...SAVED,
      }
      const ask = asked(orderBatch({ order }, { setting_notes: [note] }))
      assert.deepEqual(ask.spec, { supplier: { pk: '72' }, number: 'SO 1', date: '2026-12-01' })
      assert.strictEqual(ask.note, 'Paid    by card')
    })

    test('a new supplier has a number only once a round made it', () => {
      const snapshot = orderBatch(
        { supplier: DRAFTED_SUPPLIER },
        {
          reference_drafts: [
            {
              draft_id: NEW_SUPPLIER,
              kind: 'company',
              value: { name: 'Acme', description: '', also_manufacturer: false, logo: null },
              ...SAVED,
            },
          ],
        },
      )
      const company = { draftId: NEW_SUPPLIER, prior: null } as CompanyBinding
      const spec = { supplier: { draftId: NEW_SUPPLIER }, number: null, date: null }
      assert.deepInclude(asked(snapshot, [company]), {
        supplierLabel: 'Acme',
        supplierPk: null,
        spec,
      })
      const prior = { runId: testId('e', 1), intentId: testId('e', 2), pk: '80' }
      assert.deepInclude(asked(snapshot, [{ ...company, prior }]), { supplierPk: '80', spec })
    })

    test('a batch with no supplier can’t have one', () => {
      const unset = { absent: false, selection: { mode: 'unset' } } as const
      for (const supplier of [
        unset,
        { ...EXISTING_SUPPLIER, absent: true },
        { ...DRAFTED_SUPPLIER, absent: true },
      ]) {
        assert.include(askedOrder(orderBatch({ supplier }), []), { code: 'order_supplier_missing' })
      }
    })
  })

  test('its description is the title, cut to what InvenTree keeps, or none it would refuse', () => {
    assert.lengthOf([...orderDescription('é'.repeat(256))], 250)
    // The cut can end at a space, which InvenTree would drop.
    assert.strictEqual(orderDescription(`${'x'.repeat(235)} y`), `Bench Intake: ${'x'.repeat(235)}`)
    for (const title of ['<b>Bags</b>', 'R&amp;D']) {
      assert.strictEqual(orderDescription(title), 'Bench Intake')
    }
  })

  test('a note InvenTree would change is refused', () => {
    assert.isEmpty(orderNoteIssues({ note: null }))
    assert.isEmpty(orderNoteIssues({ note: 'Paid by card' }))
    const [issue] = orderNoteIssues({ note: 'expression (x)' })
    assert.include(issue, { code: 'stock_text_unsupported', lot_id: null })
  })

  describe('its lots', () => {
    const effect = (n: number, part: string | null = '29') =>
      ({
        lot_id: testId('1', n),
        part_id: part,
        part_operation_key: testId('5', n),
      }) as unknown as ManualEffectDto
    const ask = { supplierPk: '72' }
    const key = (snapshot: CaptureSnapshotDto, n: number) =>
      orderLineKey(contributionBarcode(snapshot.source_id, testId('2', n)))

    test('only one that follows the batch’s supplier or names it is on the order', () => {
      const reference = EXISTING_SUPPLIER.selection.reference
      const ALL = [1, 2, 3, 4, 5, 6, 7]
      const snapshot = orderBatch(
        {},
        {
          lots: ALL.map((n) => orderBatchLot(n)),
          context: [
            lotSupplier(1, { mode: 'inherit' }),
            lotSupplier(2, { mode: 'set', value: reference }),
            lotSupplier(3, { mode: 'set', value: { ...reference, pk: '9' } }),
            lotSupplier(4, { mode: 'clear' }),
            // As a merge of lots from two suppliers leaves it.
            lotSupplier(6, { mode: 'unknown' }),
            lotSupplier(7, { mode: 'unset' }),
          ],
        },
      )
      const facts = { snapshot, context: EMPTY_REVIEW_CONTEXT, ask }
      const effects = ALL.map((n) => effect(n))
      const on = requestedLots(facts, effects, []).map(({ onOrder }) => onOrder)
      assert.deepEqual(on, [true, true, false, false, true, false, false])
      const off = requestedLots({ ...facts, ask: null }, effects, [])
      assert.isTrue(off.every(({ onOrder }) => !onOrder))
    })

    test('each has its line’s key, and those of the lots it came from', () => {
      const snapshot = orderBatch(
        {},
        { lots: [orderBatchLot(1), orderBatchLot(2, { retired: true })] },
      )
      const predecessors = new Map([[testId('1', 1), [testId('1', 2)]]])
      const context = { ...EMPTY_REVIEW_CONTEXT, predecessors }
      const lots = requestedLots({ snapshot, context, ask }, [effect(1)], [])
      assert.deepEqual(lots, [
        {
          lotId: testId('1', 1),
          label: 'Lot 1',
          onOrder: true,
          part: '29',
          partSubjectId: testId('3', 1),
          key: key(snapshot, 1),
          earlierKeys: [key(snapshot, 2)],
        },
      ])
      const [unmade] = requestedLots({ snapshot, context, ask }, [effect(1, null)], [])
      assert.isNull(unmade!.part)
    })

    test('those outside the round are added, still to come, or gone', () => {
      const reference = { ...EXISTING_SUPPLIER.selection.reference, pk: '9' }
      const excluded = { reason: 'Damaged', at: SAVED.created_at }
      const snapshot = orderBatch(
        {},
        {
          lots: [
            orderBatchLot(1),
            orderBatchLot(2),
            orderBatchLot(3, { retired: true }),
            orderBatchLot(4, { excluded }),
            orderBatchLot(5),
            orderBatchLot(6, { excluded }),
            ...[7, 8, 9].map((n) => orderBatchLot(n)),
          ],
          context: [
            lotSupplier(5, { mode: 'set', value: reference }),
            lotSupplier(7, { mode: 'clear' }),
            // Its supplier may still turn out to be the order's.
            lotSupplier(8, { mode: 'unknown' }),
            lotSupplier(9, { mode: 'unset' }),
          ],
        },
      )
      const added = new Set([testId('2', 6)])
      const facts = { snapshot, context: EMPTY_REVIEW_CONTEXT, ask }
      const states = otherLots(facts, [testId('1', 1)], added).map(({ label, state }) => [
        label,
        state,
      ])
      assert.deepEqual(states, [
        ['Lot 2', 'remaining'],
        ['Lot 3', 'gone'],
        ['Lot 4', 'gone'],
        ['Lot 5', 'gone'],
        ['Lot 6', 'added'],
        ['Lot 7', 'gone'],
        ['Lot 8', 'remaining'],
        ['Lot 9', 'remaining'],
      ])
    })
  })
})
