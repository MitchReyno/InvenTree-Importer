import { createHash } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import { fieldBasis } from './field-basis.ts'
import type { LotField } from './lot-fields.ts'

const LOT = '00000000-0000-4000-8000-000000000110'
const proposal = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`

function field(key: LotField['field'], value: unknown, from: number): LotField {
  return {
    key,
    field: key,
    step: 'examine',
    proposal_id: proposal(from),
    value,
    text: String(value),
    confidence: 'low',
    sources: 1,
    path: 'examine-facts/1:quantity',
    editable: true,
    determined: true,
    conflict: false,
    alternatives: [],
    asks: true,
    operator: false,
    notImportable: [],
  }
}

const step = {
  id: 'quantity',
  prompt: 'How many?',
  assumption: 'Uses 50 until answered',
  answer: { kind: 'number' },
}

describe('fieldBasis', () => {
  test('a stock field’s basis is the digest of its lot, field, proposal and step', () => {
    const expected = createHash('sha256')
      .update(
        `{"field":"quantity","lot_id":"${LOT}","proposal_id":"${proposal(1)}","step":{"answer":{"kind":"number"},"assumption":"Uses 50 until answered","id":"quantity","prompt":"How many?"}}`,
      )
      .digest('hex')
    const basis = fieldBasis(LOT, [field('quantity', '50', 1)], 'quantity', { quantity: step })
    assert.strictEqual(basis, expected)
    assert.match(basis, /^[0-9a-f]{64}$/u)
  })

  test('a stock field’s basis changes with a newer record or another step, not another field', () => {
    const fields = [field('quantity', '50', 1), field('condition', 'new', 1)]
    const basis = fieldBasis(LOT, fields, 'quantity', { quantity: step })
    assert.notStrictEqual(
      fieldBasis(LOT, [field('quantity', '50', 2)], 'quantity', { quantity: step }),
      basis,
    )
    assert.notStrictEqual(
      fieldBasis(LOT, fields, 'quantity', {
        quantity: { ...step, assumption: 'Held until answered' },
      }),
      basis,
    )
    assert.strictEqual(
      fieldBasis(LOT, [fields[0], field('condition', 'used', 3)], 'quantity', { quantity: step }),
      basis,
    )
  })

  test('the identity basis covers both fields, whichever is asked', () => {
    const both = [field('mpn', 'LM317T', 1), field('manufacturer', 'National', 1)]
    const mpnAsked = fieldBasis(LOT, both, 'mpn', { mpn: step })
    // The same basis from either field's question: an identity answer writes both.
    assert.strictEqual(fieldBasis(LOT, both, 'manufacturer', { mpn: step }), mpnAsked)
    // Research amends only the manufacturer while only the MPN is asked.
    const amended = [both[0], field('manufacturer', 'TI', 2)]
    assert.notStrictEqual(fieldBasis(LOT, amended, 'mpn', { mpn: step }), mpnAsked)
    // The manufacturer becomes asked too.
    assert.notStrictEqual(fieldBasis(LOT, both, 'mpn', { mpn: step, manufacturer: step }), mpnAsked)
  })
})
