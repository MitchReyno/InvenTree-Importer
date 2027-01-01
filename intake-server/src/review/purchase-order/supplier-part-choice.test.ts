import { assert, describe, test } from 'vitest'
import type { LotNumbers } from './order-facts.ts'
import { chooseSupplierPart } from './supplier-part-choice.ts'

const parts = (...skus: string[]) =>
  skus.map((sku, index) => ({
    target: { pk: String(index + 1) },
    sku,
    pack: '1',
    packaging: null,
  }))

const numbers = (fields: Partial<LotNumbers>): LotNumbers => ({
  confirmed: [],
  read: [],
  ...fields,
})

function choose(given: Partial<LotNumbers>, ...skus: string[]) {
  const choice = chooseSupplierPart(numbers(given), parts(...skus))
  return choice.kind === 'found' ? choice.part.sku : choice
}

describe('supplier-part-choice', () => {
  test('a lot with no number uses the only supplier part its Part has', () => {
    assert.strictEqual(choose({}, 'A-REEL'), 'A-REEL')
    assert.deepEqual(choose({}, 'A-REEL', 'A-CUT'), { kind: 'unclear', numbers: [] })
    assert.deepEqual(choose({}), { kind: 'none' })
  })

  test('a number is never put on a supplier part with another one', () => {
    assert.deepEqual(choose({ read: ['A-CUT'] }, 'A-REEL'), { kind: 'unclear', numbers: ['A-CUT'] })
    assert.deepEqual(choose({ read: ['A-CUT'] }), { kind: 'missing', numbers: ['A-CUT'] })
  })

  test('what was confirmed counts before what was read', () => {
    const [a, b] = ['A', 'B']
    const all = { confirmed: [a!], read: [b!] }
    assert.strictEqual(choose(all, a!, b!), 'A')
    assert.strictEqual(choose({ ...all, confirmed: [] }, a!, b!), 'B')
    // A confirmed one settles it even when only the one read is a number the Part has.
    assert.deepEqual(choose(all, b!), { kind: 'unclear', numbers: ['A'] })
  })

  test('of several numbers on a label, the only one the Part has is the lot’s', () => {
    assert.strictEqual(choose({ read: ['HOUSE-1', 'SKU-9'] }, 'SKU-9'), 'SKU-9')
    const both = { kind: 'unclear' as const, numbers: ['HOUSE-1', 'SKU-9'] }
    assert.deepEqual(choose({ read: ['HOUSE-1', 'SKU-9'] }, 'HOUSE-1', 'SKU-9'), both)
  })

  test('what the operator chose settles it, whatever the numbers say', () => {
    assert.strictEqual(choose({ read: ['A-CUT'], chosen: { pk: '1' } }, 'A-REEL'), 'A-REEL')
    assert.strictEqual(choose({ chosen: { pk: '2' } }, 'A-REEL', 'A-CUT'), 'A-CUT')
    assert.strictEqual(choose({ read: ['X'], chosen: { number: 'A-NEW' } }, 'A-NEW'), 'A-NEW')
  })

  test('a chosen one the Part no longer has is asked about again, whatever else would match', () => {
    for (const chosen of [{ pk: '9' }, { number: 'A-NEW' }]) {
      const gone = { kind: 'gone' as const, chosen }
      const numbers = { read: ['A-CUT'], chosen }
      assert.deepEqual(choose(numbers, 'A-CUT'), gone)
      assert.deepEqual(choose(numbers, 'A-REEL'), gone)
      assert.deepEqual(choose({ chosen }), gone)
    }
  })

  test('a lot said to have no number is decided as one with none', () => {
    const none = { read: ['MISREAD'], confirmed: ['A-1'], chosen: { no_number: true as const } }
    assert.strictEqual(choose(none, 'A-REEL'), 'A-REEL')
    assert.deepEqual(choose(none), { kind: 'none' })
    assert.deepEqual(choose(none, 'A-REEL', 'A-CUT'), { kind: 'unclear', numbers: [] })
  })

  test('numbers compare as Match compares them, and an exact one decides between two alike', () => {
    assert.strictEqual(choose({ read: ['sku 9-nd'] }, 'SKU9-ND'), 'SKU9-ND')
    assert.strictEqual(choose({ read: ['SKU-9'] }, 'sku-9', 'SKU-9'), 'SKU-9')
    assert.deepEqual(choose({ read: ['Sku-9'] }, 'sku-9', 'SKU-9'), {
      kind: 'unclear',
      numbers: ['Sku-9'],
    })
  })
})
