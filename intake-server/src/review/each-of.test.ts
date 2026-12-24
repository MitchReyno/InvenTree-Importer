import { setImmediate } from 'node:timers/promises'
import { assert, describe, test } from 'vitest'
import { eachOf } from './each-of.ts'

describe('each-of', () => {
  test('a few run at a time, and the results keep the items’ order', async () => {
    let running = 0
    let most = 0
    const doubled = await eachOf([1, 2, 3, 4, 5, 6, 7], async (item) => {
      running += 1
      most = Math.max(most, running)
      for (let turn = 0; turn < 8 - item; turn += 1) {
        await setImmediate()
      }
      running -= 1
      return item * 2
    })

    assert.deepEqual(doubled, [2, 4, 6, 8, 10, 12, 14])
    assert.strictEqual(most, 3)
  })
})
