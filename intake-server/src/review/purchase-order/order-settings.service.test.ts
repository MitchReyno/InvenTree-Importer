import { assert, describe, test } from 'vitest'
import { DRAFTED_SUPPLIER, NEW_SUPPLIER } from '#test/support/order-batch.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { foundOrder, orderedCapture, orderedRound } from '#test/support/ordered-capture.ts'

useSystemClock()

const manual = (value: string) => ({ mode: 'manual', value }) as const
const NUMBERED = { order: { reference: manual('SO-2'), purchase_date: { mode: 'auto' } } } as const
const MOVED = { code: 'order_already_made' }

describe('order-settings.service', () => {
  test('until a round asks for the order, its settings are free to change', async () => {
    const { asked, save, setting, ELEMENT14 } = orderedCapture(foundOrder('placed'))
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
      const { asked, save, ELEMENT14, setting } = await orderedRound(made)
      assert.deepEqual(await save(NUMBERED, ELEMENT14), {
        ...MOVED,
        fields: ['supplier', 'order_number'],
      })
      const linked = { purchase_order: { ...setting, receiving: 'link' as const } }
      assert.strictEqual((await save(linked)).code, 'saved')
      assert.isEmpty(asked)
    }
  })

  test('once approved, a new supplier it is made with keeps its name', async () => {
    const { save, order } = orderedCapture()
    const named = (name: string, description = '') =>
      save({ supplier: DRAFTED_SUPPLIER }, undefined, [
        {
          draft_id: NEW_SUPPLIER,
          kind: 'company',
          value: { name, description, also_manufacturer: false, logo: null },
        },
      ])
    assert.strictEqual((await named('Rockby')).code, 'saved')
    await order('made')
    assert.deepEqual(await named('RockbyX'), { ...MOVED, fields: ['supplier'] })
    assert.strictEqual((await named('Rockby', 'Surplus')).code, 'saved')
  })

  test('a save over settings changed since is refused for that alone, and reads no order', async () => {
    const { asked, change, edit, off } = await orderedRound('made', foundOrder('placed'))
    const left = await change(off)
    const shared_tags = { base: ['reel'], value: ['tray'] }
    const late = { ...left, settings: { ...left.settings, shared_tags } }
    assert.deepEqual(await edit(late), { code: 'setting_changed', fields: ['shared_tags'] })
    assert.isEmpty(asked)
  })

  test('one InvenTree refused holds nothing', async () => {
    const { save, turnOff, ELEMENT14 } = await orderedRound('refused')
    assert.strictEqual((await save(NUMBERED, ELEMENT14)).code, 'saved')
    assert.strictEqual((await turnOff()).code, 'saved')
  })

  test('one kept though it differs holds nothing, since no round adds to it', async () => {
    const { save, turnOff, ELEMENT14 } = await orderedRound('kept', foundOrder('placed'))
    assert.strictEqual((await save(NUMBERED, ELEMENT14)).code, 'saved')
    assert.strictEqual((await turnOff()).code, 'saved')
  })

  test('a number InvenTree can’t keep is refused before there is any order', async () => {
    const { save } = orderedCapture()
    const long = { ...NUMBERED.order, reference: manual('S'.repeat(65)) }
    assert.strictEqual((await save({ order: long })).code, 'order_number_too_long')
  })
})
