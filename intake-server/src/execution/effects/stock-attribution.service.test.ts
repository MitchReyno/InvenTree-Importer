import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { effectsRun } from '#test/support/effects-run.ts'
import { RUN } from '#test/support/fake-executor.ts'
import type { Call, Instead } from '#test/support/fake-inventory.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import { keyHash } from './stock-scan.ts'

useSystemClock()

const { plan, keys } = newRecordsPlan({ version: 4, makes: 'stock' })
const [LINE] = plan.operations
const KEY = LINE!.barcode
const ITEM = '7101'
const UNREADABLE = { status: 503, body: {} }

/** The first line's calls about its key and its item, after its Part and location were checked. */
const steps = (calls: readonly Call[]) =>
  calls
    .filter(([method, kind]) => /scan|Link/.test(method) || kind === 'create_stock')
    .map(([method, given]) => (method === 'sendSupported' ? `create ${ITEM}` : [method, given]))
    .map((step) => (Array.isArray(step) ? step[0] : step))

/** Runs the plan, letting a test change replies as it goes. */
async function start() {
  let instead: Instead = () => undefined
  const run = await effectsRun(plan, (call) => instead(call))
  return {
    ...run,
    line: () => run.state(keys.newStock),
    link: () => run.state(keys.newLink),
    links: () => run.inventory.calls.filter(([method]) => method === 'sendStockLink').length,
    /** From now on, answers calls as `next` says. */
    answer(next: Instead) {
      instead = next
    },
  }
}
type Started = Awaited<ReturnType<typeof start>>
const only =
  (method: string, reply: ReturnType<Instead>, times = Infinity): Instead =>
  ([called]) => {
    if (called !== method || times <= 0) {
      return undefined
    }
    times -= 1
    return reply
  }

/** A run whose first link got no answer; `landed` says whether InvenTree stored it. */
async function linkLost({ landed }: { landed: boolean }) {
  const run = await start()
  run.answer((call) => {
    if (call[0] === 'sendStockLink') {
      if (!landed) {
        run.inventory.records.get(`create_stock:${ITEM}`)!.barcode_hash = ''
      }
      return 'drop'
    }
    return call[0] === 'scanOwnKey' && run.links() ? UNREADABLE : undefined
  })
  await run.apply()
  run.answer(() => undefined)
  return run
}
const choose = async (run: Started, kind: Parameters<Started['recover']>[1]) =>
  run.apply([await run.recover(keys.newLink, kind)])

describe('stock-attribution.service', () => {
  test('a line is made only once its key is free, then linked and read back', async () => {
    const run = await start()

    await run.apply()

    assert.deepEqual(steps(run.inventory.calls).slice(0, 5), [
      'scanOwnKey',
      `create ${ITEM}`,
      'readSupported',
      'sendStockLink',
      'scanOwnKey',
    ])
    assert.deepInclude(await run.link(), {
      certainty: 'confirmed',
      remotePks: [ITEM],
      verification: 'matches',
    })
    assert.strictEqual(
      run.inventory.records.get(`create_stock:${ITEM}`)!.barcode_hash,
      keyHash(KEY),
    )
  })

  describe('before a line is made', () => {
    test('a key another item owns stops that line alone', async () => {
      const run = await start()
      run.inventory.records.set('other:55', { pk: '55', barcode_hash: keyHash(KEY) })

      await run.apply()

      assert.deepInclude(await run.line(), {
        certainty: 'none',
        conflict: 'attribution_key_taken',
        keyOwner: '55',
      })
      assert.strictEqual((await run.state(keys.stock)).certainty, 'confirmed')
    })

    test('an answer that proves nothing leaves the line waiting', async () => {
      const run = await start()
      run.answer(only('scanOwnKey', UNREADABLE, 1))

      await run.apply()

      assert.deepInclude(await run.line(), {
        certainty: 'none',
        conflict: null,
        attributionUnreadable: true,
      })
      assert.strictEqual((await run.link()).certainty, 'none')
    })

    test('no answer at all stops the run', async () => {
      const run = await start()
      run.answer(only('scanOwnKey', 'drop', 1))

      await run.apply()

      assert.notInclude(steps(run.inventory.calls), `create ${ITEM}`)
      assert.strictEqual((await run.state(keys.stock)).certainty, 'none')
    })
  })

  describe('the item before its link', () => {
    const item = (change: object): Instead => {
      let used = false
      return ([method, kind]) => {
        if (used || method !== 'readSupported' || kind !== 'create_stock') {
          return undefined
        }
        used = true
        return { status: 200, body: { pk: ITEM, ...change } }
      }
    }

    test('is never given a key in place of another barcode', async () => {
      for (const [barcode, conflict] of [
        ['another barcode', 'attribution_conflict'],
        [KEY, 'attribution_key_unlinked'],
      ] as const) {
        const run = await start()
        run.answer(item({ barcode_hash: keyHash(barcode) }))

        await run.apply()

        assert.strictEqual((await run.link()).conflict, conflict)
        assert.strictEqual(run.links(), 1, 'only the other line is linked')
      }
    })

    test('settles its link once InvenTree says it was deleted', async () => {
      const run = await start()
      run.answer(([method, kind]) => {
        if (method === 'readSupported' && kind === 'create_stock') {
          run.inventory.records.delete(`create_stock:${ITEM}`)
          return { status: 404, body: { detail: 'No StockItem matches the given query.' } }
        }
        return undefined
      })

      await run.apply()

      assert.strictEqual((await run.link()).conflict, 'link_item_missing')
      assert.strictEqual(run.links(), 0)
    })

    test('stops the run when the read gets no answer', async () => {
      const run = await start()
      run.answer(([method, kind]) =>
        method === 'readSupported' && kind === 'create_stock' ? 'drop' : undefined,
      )

      await run.apply()

      assert.strictEqual(run.links(), 0)
      assert.strictEqual((await run.state(keys.stock)).certainty, 'none')
    })

    test('waits when it cannot be read', async () => {
      const run = await start()
      run.answer(item({ barcode_hash: 'not a hash' }))

      await run.apply()

      assert.deepInclude(await run.link(), { certainty: 'none', conflict: null })
    })
  })

  test('a link’s own reply does not confirm it', async () => {
    const run = await start()
    run.answer(([method]) =>
      method === 'scanOwnKey' && run.links() === 1 ? UNREADABLE : undefined,
    )

    await run.apply()

    assert.deepInclude(await run.link(), {
      certainty: 'unknown',
      remotePks: [ITEM],
      verification: 'unavailable',
    })
    assert.strictEqual((await run.state(keys.stock)).certainty, 'none')
  })

  test('a link whose read-back gets no answer stays unknown', async () => {
    const run = await start()
    run.answer(([method]) => (method === 'scanOwnKey' && run.links() ? 'drop' : undefined))

    await run.apply()

    assert.deepInclude(await run.link(), { certainty: 'unknown', verification: null })
  })

  test('a key another item takes just before the link is a conflict', async () => {
    const run = await start()
    run.answer(([method, kind]) => {
      if (method === 'readSupported' && kind === 'create_stock') {
        run.inventory.records.set('other:55', { pk: '55', barcode_hash: keyHash(KEY) })
      }
      return undefined
    })

    await run.apply()

    assert.deepInclude(await run.link(), { conflict: 'attribution_conflict', keyOwner: '55' })
  })

  describe('a link InvenTree refuses for no other owner', () => {
    // `BarcodeAssignSerializer` (plugin/base/barcodes/serializers.py), read from its source.
    const REFUSED = { status: 400, body: { barcode: ['This field may not be blank.'] } }

    /** Refuses the link; `keyed` says whether someone labels the item themselves meanwhile. */
    async function refused({ keyed }: { keyed: boolean }) {
      const run = await start()
      run.answer(([method]) => {
        if (method !== 'sendStockLink') {
          return undefined
        }
        run.inventory.records.get(`create_stock:${ITEM}`)!.barcode_hash = keyed ? keyHash(KEY) : ''
        return run.links() === 1 ? REFUSED : undefined
      })
      await run.apply()
      return run
    }

    test('is settled, not sent again, and the next line goes on', async () => {
      const run = await refused({ keyed: false })

      assert.deepInclude(await run.link(), { certainty: 'none', rejected: true, conflict: null })
      assert.strictEqual((await run.state(keys.stock)).certainty, 'confirmed')
      assert.strictEqual((await run.snapshot()).state, 'settled_incomplete')
    })

    test('is a conflict, not a refusal, once its key is found on another item', async () => {
      const run = await start()
      run.answer(([method]) => {
        if (method !== 'sendStockLink') {
          return undefined
        }
        run.inventory.records.get(`create_stock:${ITEM}`)!.barcode_hash = ''
        run.inventory.records.set('other:55', { pk: '55', barcode_hash: keyHash(KEY) })
        return REFUSED
      })
      await run.apply()

      assert.deepInclude(await run.link(), {
        conflict: 'attribution_conflict',
        keyOwner: '55',
        rejected: false,
      })
    })

    test('is confirmed if the read-back finds its key on the item after all', async () => {
      const run = await refused({ keyed: true })

      assert.deepInclude(await run.link(), { certainty: 'confirmed', rejected: false })
    })
  })

  describe('a link with no answer', () => {
    test('that landed is confirmed by looking, and not sent again', async () => {
      const run = await linkLost({ landed: true })
      assert.strictEqual((await run.link()).certainty, 'unknown')
      const sent = run.links()

      await choose(run, 'verify_effect')

      assert.strictEqual((await run.link()).certainty, 'confirmed')
      assert.strictEqual(run.links(), sent)
    })

    test('that did not land is sent once more, after looking', async () => {
      const run = await linkLost({ landed: false })
      await choose(run, 'verify_effect')
      assert.deepInclude(await run.link(), {
        certainty: 'unknown',
        verification: 'missing_or_changed',
      })
      const sent = run.links()

      await choose(run, 'resend_link')

      assert.strictEqual((await run.link()).certainty, 'confirmed')
      assert.strictEqual(run.links(), sent + 1)
    })

    test('that lands after it was looked for is not sent again', async () => {
      const run = await linkLost({ landed: false })
      await choose(run, 'verify_effect')
      const sent = run.links()
      run.inventory.records.get(`create_stock:${ITEM}`)!.barcode_hash = keyHash(KEY)

      await choose(run, 'resend_link')

      assert.strictEqual((await run.link()).certainty, 'confirmed')
      assert.strictEqual(run.links(), sent)
    })

    /** A resend that was lost as well, and then looked for without being found. */
    async function resendLost() {
      const run = await linkLost({ landed: false })
      await choose(run, 'verify_effect')
      run.answer((call) => {
        if (call[0] === 'sendStockLink') {
          run.inventory.records.get(`create_stock:${ITEM}`)!.barcode_hash = ''
          return 'drop'
        }
        return undefined
      })
      await choose(run, 'resend_link')
      run.answer(() => undefined)
      return run
    }

    test('twice can be settled without its barcode', async () => {
      const run = await resendLost()
      const sent = run.links()

      await choose(run, 'settle_without_link')

      assert.deepInclude(await run.link(), { certainty: 'none', conflict: 'link_not_attributed' })
      assert.strictEqual(run.links(), sent)
    })

    test('twice is confirmed instead if the key has turned up on its item', async () => {
      const run = await resendLost()
      const settle = await run.recover(keys.newLink, 'settle_without_link')
      run.inventory.records.get(`create_stock:${ITEM}`)!.barcode_hash = keyHash(KEY)

      await run.apply([settle])

      assert.deepInclude(await run.link(), { certainty: 'confirmed', conflict: null })
    })

    test('twice stays open if the last look proves nothing', async () => {
      const run = await resendLost()
      const settle = await run.recover(keys.newLink, 'settle_without_link')
      run.answer(only('scanOwnKey', UNREADABLE))

      await run.apply([settle])

      assert.deepInclude(await run.link(), { certainty: 'unknown', conflict: null })
    })

    test('is not resent over another barcode, which an earlier link may yet replace', async () => {
      const run = await linkLost({ landed: false })
      await choose(run, 'verify_effect')
      const sent = run.links()
      run.inventory.records.get(`create_stock:${ITEM}`)!.barcode_hash = keyHash('another')

      await choose(run, 'resend_link')

      assert.strictEqual(run.links(), sent)
      assert.deepInclude(await run.link(), { certainty: 'unknown', conflict: null })
    })
  })

  test('a link interrupted before its result is closed as lost, then looked for', async () => {
    const run = await linkLost({ landed: true })
    // The writer stopped before it could record the reply.
    const { createIntentId } = await run.link()
    for (const table of ['executor_supported_result', 'executor_supported_effect'] as const) {
      run.tables[table] = run.tables[table]!.filter((row) => row.intent_id !== createIntentId)
    }
    run.tables.executor_supported_assessment = []

    await choose(run, 'verify_effect')

    const closed = run.tables.executor_supported_result!.find(
      (row) => row.intent_id === createIntentId,
    )
    assert.strictEqual(closed!.outcome, 'transport_loss')
    assert.strictEqual((await run.link()).certainty, 'confirmed')
    assert.isTrue(run.tables.executor_supported_intent!.every((row) => row.run_id === RUN.runId))
  })
})
