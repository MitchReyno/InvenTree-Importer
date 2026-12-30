import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { effectsRun } from '#test/support/effects-run.ts'
import type { Instead } from '#test/support/fake-inventory.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import { orderRun } from '#test/support/order-run.ts'

useSystemClock()

const PHOTO = '13001'
const ITEM = '7101'
const UNAVAILABLE = { status: 503, body: {} }

/** A `/4` run whose first line has a photo, and whose replies a test may change as it goes. */
async function start() {
  const { plan, keys } = newRecordsPlan({ version: 4, makes: 'stock' })
  let instead: Instead = () => undefined
  const run = await effectsRun(plan, (call) => instead(call))
  return {
    ...run,
    keys,
    photo: () => run.state(keys.photo),
    uploads: () => run.inventory.calls.filter(([method]) => method === 'sendStockAttachment'),
    look: async () => run.apply([await run.recover(keys.photo, 'verify_effect')]),
    answer(next: Instead) {
      instead = next
    },
  }
}
/** Answers calls to `method` once the photo's line has been linked. */
const afterLink = (
  run: Awaited<ReturnType<typeof start>>,
  method: string,
  reply: ReturnType<Instead>,
): Instead => {
  return ([called]) => {
    const linked = run.inventory.calls.some(([sent]) => sent === 'sendStockLink')
    return linked && called === method ? reply : undefined
  }
}

describe('stock-attachment-apply.service', () => {
  test('a photo goes to its linked item and is confirmed by downloading it', async () => {
    const { apply, inventory, photo, uploads } = await start()

    await apply()

    assert.deepInclude(await photo(), {
      certainty: 'confirmed',
      remotePks: [PHOTO],
      verification: 'matches',
    })
    assert.lengthOf(uploads(), 1)
    assert.deepInclude(inventory.records.get(`attachment:${PHOTO}`), {
      model_type: 'stockitem',
      model_id: ITEM,
    })
  })

  test('no photo is uploaded until its item is linked', async () => {
    const { answer, apply, keys, photo, state, uploads } = await start()
    answer(([method, kind]) =>
      method === 'readSupported' && kind === 'create_stock'
        ? { status: 200, body: { pk: ITEM, barcode_hash: 'unreadable' } }
        : undefined,
    )
    await apply()

    assert.strictEqual((await state(keys.newStock)).certainty, 'confirmed')
    assert.lengthOf(uploads(), 0)
    assert.deepInclude(await photo(), { certainty: 'none', dependencyUnconfirmed: true })
  })

  test('a photo of a received item waits for the receipt alone, since it is linked by it', async () => {
    const run = await orderRun({ photographed: true })
    await run.apply()

    assert.deepEqual(await run.ends(run.keys.stock, run.keys.photo), ['confirmed', 'confirmed'])
    assert.notInclude(run.writes(), 'sendStockLink')
  })

  test('nor unless the item still answers for itself', async () => {
    for (const reply of [
      UNAVAILABLE,
      { status: 200, body: { pk: '7102' } },
      { status: 200, body: [] },
      'drop',
    ] as const) {
      const run = await start()
      run.answer(afterLink(run, 'readSupported', reply))
      await run.apply()

      assert.lengthOf(run.uploads(), 0)
      assert.strictEqual((await run.state(run.keys.stock)).certainty, 'none', 'the run stops there')
    }
  })

  test('a photo not proven by its download is looked for, never sent again', async () => {
    const run = await start()
    run.answer(afterLink(run, 'readPartAttachmentFile', UNAVAILABLE))
    await run.apply()
    assert.deepInclude(await run.photo(), { certainty: 'unknown', verification: 'unavailable' })
    run.answer(() => undefined)
    await run.apply()

    await run.look()

    assert.strictEqual((await run.photo()).certainty, 'confirmed')
    assert.lengthOf(run.uploads(), 1)
  })

  test('a check that gets no answer records nothing', async () => {
    const run = await start()
    run.answer(afterLink(run, 'readPartAttachmentFile', 'drop'))
    await run.apply()

    assert.deepInclude(await run.photo(), { certainty: 'unknown', verification: null })
  })

  test('a lost upload stops the run', async () => {
    const run = await start()
    run.answer(afterLink(run, 'sendStockAttachment', 'drop'))
    await run.apply()

    assert.deepInclude(await run.photo(), { certainty: 'unknown', remotePks: [] })
    assert.strictEqual((await run.state(run.keys.stock)).certainty, 'none')
    await expect(run.look()).rejects.toThrow('unattributed_effect_not_verifiable')
  })

  test('a photo deleted along with its item is settled', async () => {
    const run = await start()
    run.answer(afterLink(run, 'readPartAttachmentFile', UNAVAILABLE))
    await run.apply()
    run.answer(() => undefined)
    run.inventory.records.delete(`attachment:${PHOTO}`)
    run.inventory.records.delete(`create_stock:${ITEM}`)

    await run.look()

    assert.deepInclude(await run.photo(), {
      certainty: 'none',
      conflict: 'attachment_parent_missing',
    })
  })
})
