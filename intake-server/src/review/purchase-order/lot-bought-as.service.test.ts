import { assert, describe, test } from 'vitest'
import type { ClaimOutcome } from '#/execution/claims.service.ts'
import type { HeldSupplierPart, OrderReader } from '#/inventory/order-reads.ts'
import { heldParts, isAdded } from './lot-bought-as.service.ts'
import { NEW_PART } from './lot-supplier-part.ts'

const reel: HeldSupplierPart = { pk: '3002', sku: 'A-REEL', pack: '1', packaging: null }
const NONE = { virtual: false, purchaseable: true, supplierParts: [] }

/** An InvenTree that answers these for a Part, noting what it was asked. */
function reader({ purchaseable = true, count = 1, part = 'found' } = {}) {
  const asked: string[] = []
  const answers = {
    part: async (pk: string) => {
      asked.push(`part ${pk}`)
      const value = { pk, purchaseable, virtual: false }
      return part === 'found' ? { kind: part, value } : { kind: part }
    },
    supplierParts: async (read: { part: string; supplier: string }) => {
      asked.push(`supplier parts of ${read.part} from ${read.supplier}`)
      return { kind: 'found', count, rows: [reel] }
    },
  } as unknown as OrderReader
  return { answers, asked }
}

describe('lot-bought-as.service', () => {
  test('the Part’s supplier parts from the order’s supplier are read', async () => {
    const { answers, asked } = reader()
    assert.deepEqual(await heldParts(answers, { part: '144' }, { supplierPk: '72' }), {
      ...NONE,
      supplierParts: [reel],
    })
    assert.deepEqual(asked, ['part 144', 'supplier parts of 144 from 72'])
  })

  test('a Part it doesn’t have isn’t asked about, nor the list of a supplier it doesn’t have', async () => {
    const { answers, asked } = reader()
    assert.deepEqual(await heldParts(answers, { part: null }, { supplierPk: '72' }), NEW_PART)
    assert.isEmpty(asked)
    assert.deepEqual(await heldParts(answers, { part: '144' }, { supplierPk: null }), NONE)
    assert.deepEqual(asked, ['part 144'])
  })

  test('a Part it doesn’t buy has none, and its list, which InvenTree refuses, isn’t asked for', async () => {
    const { answers, asked } = reader({ purchaseable: false })
    assert.deepEqual(await heldParts(answers, { part: '144' }, { supplierPk: '72' }), {
      ...NONE,
      purchaseable: false,
    })
    assert.deepEqual(asked, ['part 144'])
  })

  test('nothing is said of a Part or a list that wasn’t shown whole', async () => {
    for (const shown of [{ part: 'not_found' }, { part: 'unavailable' }, { count: 101 }]) {
      const { answers } = reader(shown)
      assert.isNull(await heldParts(answers, { part: '144' }, { supplierPk: '72' }))
    }
  })

  test('a lot counts as added once InvenTree has it, not while its round may still add it', () => {
    const added = (outcome: ClaimOutcome) => isAdded({ live: { outcome } })
    assert.deepEqual((['made', 'kept', 'gone'] as const).map(added), [true, true, true])
    assert.deepEqual((['waiting', 'unknown', 'not_made'] as const).map(added), [
      false,
      false,
      false,
    ])
    assert.isFalse(isAdded({ live: null }))
    assert.isFalse(isAdded(undefined))
  })
})
