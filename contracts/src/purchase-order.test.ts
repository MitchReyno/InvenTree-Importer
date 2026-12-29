import { assert, describe, test } from 'vitest'
import { isPlaceholderSku, ORDER_WARNINGS, placeholderSku } from './purchase-order.ts'

describe('purchase-order', () => {
  test('a placeholder is made from its Part’s identity, and known however it is written', () => {
    const sku = placeholderSku(`1a2b3c4d${'0'.repeat(56)}`)
    assert.strictEqual(sku, 'NO-SKU-1A2B3C4D')
    for (const written of [sku, sku.toLowerCase(), ` ${sku} `]) {
      assert.isTrue(isPlaceholderSku(written))
    }
    for (const other of ['NO-SKU', 'NO-SKU-1A2B3C4', `${sku}5`, 'NO-SKU-1A2B3C4G', 'M-144']) {
      assert.isFalse(isPlaceholderSku(other), other)
    }
  })

  test('one is never made from anything but a digest', () => {
    for (const wrong of ['', '1a2b', 'not a digest at all']) {
      assert.throws(() => placeholderSku(wrong), 'placeholder_identity_invalid')
    }
  })

  test('each warning has its own code', () => {
    assert.lengthOf(new Set(ORDER_WARNINGS), ORDER_WARNINGS.length)
  })
})
