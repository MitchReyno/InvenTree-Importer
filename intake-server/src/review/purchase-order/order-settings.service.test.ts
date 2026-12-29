import { randomUUID } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import type { HeldOrder } from '#/inventory/order-reads.ts'
import { heldOrder } from '#test/support/order-round.ts'
import { orderedCapture } from '#test/support/ordered-capture.ts'

useSystemClock()

const manual = (value: string) => ({ mode: 'manual', value }) as const
const NUMBERED = { order: { reference: manual('SO-2'), purchase_date: { mode: 'auto' } } } as const
const found = (status: HeldOrder['status']) =>
  ({ kind: 'found', value: heldOrder({ status }) }) as const
const MOVED = { code: 'order_already_made' }

/** A batch that asked for an order, with what became of it and what InvenTree now shows of it. */
async function ordered(
  made: Parameters<ReturnType<typeof orderedCapture>['order']>[0],
  shown?: Parameters<typeof orderedCapture>[0],
) {
  const batch = orderedCapture(shown)
  assert.strictEqual((await batch.save()).code, 'saved')
  await batch.order(made)
  const { setting, save } = batch
  const off = { purchase_order: { ...setting, enabled: false } }
  return { ...batch, turnOff: () => save(off), off }
}

describe('order-settings.service', () => {
  test('until a round asks for the order, its settings are free to change', async () => {
    const { asked, save, setting, ELEMENT14 } = orderedCapture(found('placed'))
    const { snapshot } = await save()
    assert.deepEqual(snapshot!.settings_intent!.value.purchase_order, setting)
    assert.strictEqual((await save(NUMBERED, ELEMENT14)).code, 'saved')
    assert.strictEqual(
      (await save({ purchase_order: { ...setting, enabled: false } })).code,
      'saved',
    )
    assert.strictEqual((await save()).code, 'saved')
    assert.isEmpty(asked)
  })

  test('once approved it keeps the supplier, number and date it is made with', async () => {
    for (const made of ['waiting', 'unknown', 'made'] as const) {
      const { asked, save, ELEMENT14, setting } = await ordered(made)
      assert.deepEqual(await save(NUMBERED, ELEMENT14), {
        ...MOVED,
        fields: ['supplier', 'order_number'],
      })
      const linked = { purchase_order: { ...setting, receiving: 'link' as const } }
      assert.strictEqual((await save(linked)).code, 'saved')
      assert.isEmpty(asked)
    }
  })

  test('one InvenTree refused holds nothing', async () => {
    const { save, turnOff, ELEMENT14 } = await ordered('refused')
    assert.strictEqual((await save(NUMBERED, ELEMENT14)).code, 'saved')
    assert.strictEqual((await turnOff()).code, 'saved')
  })

  test('one kept though it differs holds nothing, since no round adds to it', async () => {
    const { save, turnOff, ELEMENT14 } = await ordered('kept', found('placed'))
    assert.strictEqual((await save(NUMBERED, ELEMENT14)).code, 'saved')
    assert.strictEqual((await turnOff()).code, 'saved')
  })

  test('it is left only once InvenTree shows that it ended', async () => {
    for (const [shown, code] of [
      [found('placed'), 'order_already_made'],
      [found('complete'), 'order_already_made'],
      [found('cancelled'), 'saved'],
      [{ kind: 'not_found' }, 'saved'],
      [{ kind: 'unavailable', reason: 'transport' }, 'order_unreadable'],
      [undefined, 'order_unreadable'],
    ] as const) {
      const { asked, turnOff } = await ordered('made', shown)
      assert.strictEqual((await turnOff()).code, code, JSON.stringify(shown))
      assert.deepEqual(asked, shown ? ['12'] : [])
    }
  })

  test('one with no ID can’t be left, since nothing can say what became of it', async () => {
    for (const made of ['waiting', 'unknown'] as const) {
      const { asked, turnOff } = await ordered(made, found('cancelled'))
      assert.strictEqual((await turnOff()).code, 'order_unsettled')
      assert.isEmpty(asked)
    }
  })

  test('an ended one isn’t taken up again, and a new one may be', async () => {
    const { save, turnOff, setting } = await ordered('made', found('cancelled'))
    await turnOff()
    assert.strictEqual((await save()).code, 'order_ended')
    const next = { purchase_order: { ...setting, draft_id: randomUUID() } }
    assert.strictEqual((await save(next)).code, 'saved')
  })

  test('a number InvenTree can’t keep is refused before there is any order', async () => {
    const { save } = orderedCapture()
    const long = { ...NUMBERED.order, reference: manual('S'.repeat(65)) }
    assert.strictEqual((await save({ order: long })).code, 'order_number_too_long')
  })
})
