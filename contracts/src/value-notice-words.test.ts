import { assert, describe, test } from 'vitest'
import {
  overrideReason,
  overrideText,
  RESPONSE_GUIDANCE,
  valueReason,
  valueText,
} from './value-notice-words.ts'

describe('overrideText', () => {
  const words = (
    field: Parameters<typeof overrideText>[0],
    value: Parameters<typeof overrideText>[1],
  ) => overrideText(field, value, 'operator', 'Vishay')

  test('each field’s value is its display text', () => {
    assert.strictEqual(words('quantity', '480'), '480')
    assert.strictEqual(words('packaging', { kind: 'reel', seal: 'sealed' }), 'reel, sealed')
    assert.strictEqual(words('condition', 'attention'), 'Needs attention')
    assert.strictEqual(words('manufacturer', { company_pk: '12' }), 'Vishay')
    assert.strictEqual(overrideText('manufacturer', { company_pk: '99' }, 'operator'), 'company 99')
    assert.strictEqual(words('manufacturer', { name: 'New Maker' }), 'New Maker')
  })

  test('an agent reads back the text it wrote, not a label for it', () => {
    assert.strictEqual(overrideText('condition', ' attention ', 'agent'), 'attention')
    assert.strictEqual(overrideText('manufacturer', { name: 'Vishay' }, 'agent'), 'Vishay')
  })

  test('a state is worded for who gave it, never left blank', () => {
    assert.strictEqual(words('date_code', { cleared: true }), 'cleared')
    assert.strictEqual(words('date_code', { unknown: true }), 'marked unknown')
    assert.strictEqual(overrideText('quantity', { unknown: true }, 'agent'), 'not determined')
  })

  test('long text is cut by code point to what a revision’s value takes', () => {
    const text = words('packaging', { kind: '🎞'.repeat(600) })
    assert.lengthOf([...text], 512)
    assert.match(text, /…$/)
  })
})

describe('overrideReason', () => {
  const quantity = { lot: 'Reel A', field: 'quantity' as const, agent: '500', operator: '480' }

  test('one override says both values, whose stands and how to respond', () => {
    assert.strictEqual(
      overrideReason([quantity]),
      `The operator set this lot's quantity to 480; you gave 500. Their value stands. Check anything else of yours that rested on 500, and publish the field again only with new evidence that conflicts. ${RESPONSE_GUIDANCE}`,
    )
  })

  test('a cleared, unknown or undetermined value reads as a sentence', () => {
    assert.include(
      overrideReason([{ ...quantity, field: 'date_code', operator: 'cleared' }]),
      "The operator cleared this lot's date code; you gave 500.",
    )
    assert.include(
      overrideReason([{ ...quantity, operator: 'marked unknown' }]),
      "The operator marked this lot's quantity as unknown; you gave 500.",
    )
    const undetermined = overrideReason([{ ...quantity, agent: 'not determined' }])
    assert.include(undetermined, 'quantity to 480; you could not determine it. Their value stands.')
    assert.include(undetermined, 'rested on it being undetermined')
  })

  test('several overrides are listed by lot', () => {
    const reason = overrideReason([
      quantity,
      { lot: 'Reel B', field: 'packaging', agent: 'bag', operator: 'reel' },
    ])
    assert.include(
      reason,
      'The operator replaced 2 of your values: Reel A quantity 500 to 480; Reel B packaging bag to reel. Their values stand.',
    )
    assert.isTrue(reason.endsWith(RESPONSE_GUIDANCE))
  })

  test('more than fit are counted, and the guidance is always whole', () => {
    const many = Array.from({ length: 132 }, (_, index) => ({
      lot: `Lot ${index} ${'x'.repeat(200)}`,
      field: 'packaging' as const,
      agent: 'a'.repeat(512),
      operator: 'b'.repeat(512),
    }))
    const reason = overrideReason(many)
    assert.isAtMost([...reason].length, 2048)
    assert.match(reason, /; and \d+ more\. Their values stand\./)
    assert.isTrue(reason.endsWith(RESPONSE_GUIDANCE))
  })
})

describe('valueText', () => {
  test('a value is its display text, whoever gave it', () => {
    assert.strictEqual(valueText('quantity', '480', 'agent'), '480')
    assert.strictEqual(
      valueText('packaging', { kind: 'reel', seal: 'sealed' }, 'agent'),
      'reel, sealed',
    )
    assert.strictEqual(valueText('condition', 'attention', 'agent'), 'Needs attention')
    assert.strictEqual(valueText('condition', 'attention', 'operator'), 'Needs attention')
  })

  test('a state is worded for who gave it, and only a value nobody gave is null', () => {
    assert.strictEqual(valueText('date_code', { cleared: true }, 'operator'), 'cleared')
    assert.strictEqual(valueText('date_code', { unknown: true }, 'operator'), 'marked unknown')
    assert.strictEqual(valueText('date_code', { unknown: true }, 'agent'), 'not determined')
    assert.isNull(valueText('date_code', null, undefined))
  })
})

describe('valueReason', () => {
  const quantity = { lot: 'Reel A', field: 'quantity' as const, to: '480' }

  test('one value says what it is now, what to do and how to respond', () => {
    assert.strictEqual(
      valueReason([quantity]),
      `This lot's quantity is now 480, so your outputs that used the earlier value are stale. Publish them again from the new value, naming it in relies_on.values with the ref given here. ${RESPONSE_GUIDANCE}`,
    )
    assert.include(
      valueReason([{ ...quantity, field: 'date_code', to: 'cleared' }]),
      "This lot's date code is now cleared, so",
    )
    assert.include(
      valueReason([{ ...quantity, to: null }]),
      "This lot's quantity no longer has a value, so",
    )
  })

  test('several values are listed by lot, and more than fit are counted', () => {
    assert.include(
      valueReason([quantity, { lot: 'Reel B', field: 'packaging', to: null }]),
      '2 values your outputs used changed: Reel A quantity is now 480; Reel B packaging no longer has a value, so',
    )
    const reason = valueReason(
      Array.from({ length: 80 }, (_, index) => ({
        ...quantity,
        lot: `Lot ${index} ${'x'.repeat(200)}`,
      })),
    )
    assert.isAtMost([...reason].length, 2048)
    assert.match(reason, /; and \d+ more, so/)
    assert.isTrue(reason.endsWith(RESPONSE_GUIDANCE))
  })
})
