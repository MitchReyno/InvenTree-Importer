import { assert, describe, test } from 'vitest'
import {
  decided,
  decidedStockFact,
  examinePackaging,
  given,
  heldQuantity,
  heldSelection,
  stockFactConfirm,
  type Facts,
} from './records-stock.ts'
import { captureLot, captureSnapshot, nextCapture, type CaptureLotDto } from './testing/capture.ts'
import { TEST_IDS, testId } from './testing/ids.ts'

const upper = (value: string) => value.toUpperCase()

describe('records-stock', () => {
  describe('what the operator holds', () => {
    test('is their own choice first, then a default that is set', () => {
      const set = { mode: 'set', value: 'A1' }

      assert.deepEqual(heldSelection(set, { mode: 'set', value: 'B2' }), { value: 'A1' })
      assert.deepEqual(heldSelection({ mode: 'clear' }, set), { cleared: true })
      assert.deepEqual(heldSelection({ mode: 'unknown' }, set), { unknown: true })
      assert.deepEqual(heldSelection({ mode: 'inherit' }, set), { value: 'A1' })
    })

    test('is nothing while they have not chosen', () => {
      for (const fallback of [
        undefined,
        { mode: 'clear' },
        { mode: 'unknown' },
        { mode: 'unset' },
      ]) {
        assert.isUndefined(heldSelection({ mode: 'inherit' }, fallback))
      }
      assert.isUndefined(heldSelection({ mode: 'unset' }, { mode: 'set', value: 'A1' }))
    })

    test('reads as its text, or as none once cleared or unknown', () => {
      assert.strictEqual(decided({ mode: 'set', value: 'a1' }, undefined, upper), 'A1')
      assert.isNull(decided({ mode: 'clear' }, undefined, upper))
      assert.isNull(decided({ mode: 'unknown' }, undefined, upper))
      assert.isUndefined(decided({ mode: 'inherit' }, undefined, upper))
    })
  })

  test('a lot the operator made takes the batch’s quantity; one an agent made does not', () => {
    const capture = captureSnapshot({
      defaults: { quantity: { mode: 'set', value: '5' }, location: { mode: 'unset' } },
    })
    const held = (change: Partial<CaptureLotDto>) => heldQuantity(capture, captureLot(change))

    assert.deepEqual(held({ quantity: { mode: 'inherit' } }), { value: '5' })
    assert.isUndefined(held({ quantity: { mode: 'inherit' }, origin: 'agent' }))
    assert.deepEqual(held({ quantity: { mode: 'set', value: '7' }, origin: 'agent' }), {
      value: '7',
    })
    assert.deepEqual(held({ quantity: { mode: 'unset' } }), { cleared: true })
    assert.deepEqual(held({ quantity: { mode: 'clear' } }), { cleared: true })
  })

  test('a fact the operator decided reads as they or their default set it', () => {
    const [lot, other] = [TEST_IDS.lot, testId('a', 2)]
    const capture = nextCapture(captureSnapshot(), { events: 1, batch: 1 }, (read) => ({
      ...read,
      lots: [captureLot(), captureLot({ id: other })],
      stock: {
        defaults: {
          batch: { mode: 'set', value: '2204' },
          packaging: { mode: 'set', value: { kind: 'Reel', seal: 'sealed' } },
        },
        lots: [
          {
            lot_id: lot,
            batch: { mode: 'clear' },
            packaging: { mode: 'set', value: { kind: 'Tube' } },
            condition: { mode: 'set', value: 'damaged' },
          },
        ],
      },
    }))
    const facts = (id: string) =>
      (['date_code', 'packaging', 'condition'] as const).map((field) =>
        decidedStockFact(capture, id, field),
      )

    assert.deepEqual(facts(lot), [null, 'Tube', 'damaged'])
    assert.deepEqual(facts(other), ['2204', 'Reel, sealed', undefined])
  })

  test('a fact Examine could not determine gives no value', () => {
    const facts = (date_code: unknown) =>
      ({ id: 'facts', value: { date_code } }) as unknown as Facts
    const read = { value: '2204', confidence: 'high' }

    assert.deepEqual(given(facts(read), 'date_code'), read as never)
    assert.isUndefined(given(facts({ determined: false, why: 'Too worn to read' }), 'date_code'))
    assert.isUndefined(given(facts(undefined), 'date_code'))
  })

  test('packaging leaves off a seal Examine could not read', () => {
    assert.deepEqual(examinePackaging({ kind: ' Reel ', seal: 'sealed' }), {
      kind: 'Reel',
      seal: 'sealed',
    })
    assert.deepEqual(examinePackaging({ kind: 'Reel', seal: 'unknown' }), { kind: 'Reel' })
  })

  describe('confirming a fact', () => {
    const blocked = (field: Parameters<typeof stockFactConfirm>[0], value: unknown) => {
      const confirm = stockFactConfirm(field, value)?.confirm
      return confirm && 'blocked' in confirm ? confirm.blocked : undefined
    }

    test('sets a date code as the batch, unless it could not be one', () => {
      assert.deepEqual(stockFactConfirm('date_code', ' 2204 '), {
        text: '2204',
        confirm: { batch: { mode: 'set', value: '2204' } },
      })
      assert.isUndefined(blocked('date_code', '2'.repeat(100)))
      assert.match(blocked('date_code', '2'.repeat(101))!, /too long/)
      assert.match(blocked('date_code', '22\n04')!, /control character/)
    })

    test('sets packaging whole, with its seal, when InvenTree has room', () => {
      assert.deepEqual(stockFactConfirm('packaging', { kind: 'Reel', seal: 'unknown' }), {
        text: 'Reel',
        confirm: { packaging: { mode: 'set', value: { kind: 'Reel' } } },
      })
      assert.isUndefined(blocked('packaging', { kind: 'a'.repeat(50), seal: 'unknown' }))
      assert.match(blocked('packaging', { kind: 'a'.repeat(50), seal: 'sealed' })!, /50-character/)
      assert.match(blocked('packaging', { kind: 'Reel\nof 5', seal: 'sealed' })!, /control/)
    })

    test('sets a condition its words name, and shows them beside it', () => {
      assert.deepEqual(stockFactConfirm('condition', 'Bent leads'), {
        text: 'Damaged',
        original: 'Bent leads',
        confirm: { condition: { mode: 'set', value: 'damaged' } },
      })
      assert.strictEqual(stockFactConfirm('condition', 'Curious')?.text, 'Curious')
      assert.match(blocked('condition', 'Curious')!, /five conditions/)
    })

    test('has nothing to offer for a blank one, and clips a long one', () => {
      assert.isNull(stockFactConfirm('date_code', ' '))
      assert.isNull(stockFactConfirm('packaging', { kind: ' ', seal: 'sealed' }))
      assert.isNull(stockFactConfirm('condition', ' '))
      assert.strictEqual(
        stockFactConfirm('condition', '😀'.repeat(257))?.text,
        `${'😀'.repeat(255)}…`,
      )
    })
  })
})
