import { assert, describe, test } from 'vitest'
import { isSessionDeliveredImage } from '@invimport/contracts'
import { deliveredScale } from './delivered-scale.ts'

describe('delivered-scale', () => {
  test('the scale is the delivered size over the source size, to four decimals', () => {
    assert.strictEqual(deliveredScale(768, 4000), 0.192)
    assert.strictEqual(deliveredScale(2576, 8160), 0.3157)
    assert.strictEqual(deliveredScale(768, 768), 1)
  })

  test('a source too long for four decimals gets its exact scale, which the contract accepts', () => {
    const scale = deliveredScale(768, 16_000_000)
    assert.strictEqual(scale, 0.000048)
    const delivered = {
      page: 1,
      width: 768,
      height: 1,
      scale,
      media_type: 'image/png',
      sha256: '0'.repeat(64),
    }
    assert.isTrue(isSessionDeliveredImage(delivered))
    assert.isFalse(isSessionDeliveredImage({ ...delivered, scale: 0 }))
  })
})
