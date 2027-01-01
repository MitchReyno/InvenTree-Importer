import { valueRef } from '@invimport/contracts'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { factsRoute, LOT, lotCapture, SIBLING } from '#test/support/lot-facts.ts'
import { valuesInForce } from './lot-values.service.ts'

describe('lot-values.service', () => {
  test('gives each lot’s own values, the one with no facts record included', async () => {
    const { pool, queries } = fakePool([factsRoute()])

    const values = await valuesInForce(await pool.connect(), lotCapture({ mode: 'inherit' }), [
      LOT,
      SIBLING,
    ])

    assert.deepEqual(
      [LOT, SIBLING].map((lot) => values.get(lot)!.quantity.ref),
      [valueRef(LOT, 'quantity', '10'), valueRef(SIBLING, 'quantity', '7')],
    )
    assert.lengthOf(queries, 1)
  })

  test('of no lot reads nothing', async () => {
    const { pool, queries } = fakePool([])
    const values = await valuesInForce(await pool.connect(), lotCapture({ mode: 'inherit' }), [])
    assert.strictEqual(values.size, 0)
    assert.isEmpty(queries)
  })
})
