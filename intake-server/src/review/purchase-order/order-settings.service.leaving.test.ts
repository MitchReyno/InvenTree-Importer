import { randomUUID } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { found, orderedRound } from '#test/support/ordered-capture.ts'

useSystemClock()

describe('order-settings.service', () => {
  test('it is left only once InvenTree shows that it ended', async () => {
    for (const [shown, code] of [
      [found('placed'), 'order_already_made'],
      [found('complete'), 'order_already_made'],
      [found('cancelled'), 'saved'],
      [{ kind: 'not_found' }, 'saved'],
      [{ kind: 'unavailable', reason: 'transport' }, 'order_unreadable'],
      [undefined, 'order_unreadable'],
    ] as const) {
      const { asked, turnOff } = await orderedRound('made', shown)
      assert.strictEqual((await turnOff()).code, code, JSON.stringify(shown))
      assert.deepEqual(asked, shown ? ['12'] : [])
    }
  })

  test('one with no ID can’t be left, since nothing can say what became of it', async () => {
    for (const made of ['waiting', 'unknown'] as const) {
      const { asked, turnOff } = await orderedRound(made, found('cancelled'))
      assert.strictEqual((await turnOff()).code, 'order_unsettled')
      assert.isEmpty(asked)
    }
  })

  test('an ended one isn’t taken up again, and a new one may be', async () => {
    const { save, turnOff, setting } = await orderedRound('made', found('cancelled'))
    await turnOff()
    assert.strictEqual((await save()).code, 'order_ended')
    const next = { purchase_order: { ...setting, draft_id: randomUUID() } }
    assert.strictEqual((await save(next)).code, 'saved')
  })
})
