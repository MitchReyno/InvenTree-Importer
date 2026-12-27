import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { effectsRun } from '#test/support/effects-run.ts'
import type { Instead } from '#test/support/fake-inventory.ts'
import type { SupportedState } from './effects-state.service.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'

useSystemClock()

const PLANNED = ['NOS', 'nsn:5961-00-123-4567']
const { plan, keys } = newRecordsPlan({ version: 5, makes: 'stock', stockTags: PLANNED })
const ITEM = '7101'
const UNREADABLE = { status: 503, body: {} }
const GONE: Partial<SupportedState> = {
  certainty: 'none',
  conflict: 'own_record_missing',
  remotePks: [ITEM],
}
const NOTHING_SENT: Partial<SupportedState> = { certainty: 'none', conflict: null, remotePks: [] }

/** Runs the plan, letting a test change replies as it goes. */
async function start() {
  let instead: Instead = () => undefined
  const run = await effectsRun(plan, (call) => instead(call))
  const calls = (method: string) =>
    run.inventory.calls.filter(([called, pk]) => called === method && pk === ITEM).length
  return {
    ...run,
    item: () => run.inventory.records.get(`create_stock:${ITEM}`)!,
    tags: () => run.state(keys.newTags),
    updates: () => calls('sendStockTags'),
    reads: () => calls('readTaggedStock'),
    /** From now on, answers calls about the first line's item as `next` says. */
    answer(next: Instead) {
      instead = (call) => (call[1] === ITEM ? next(call) : undefined)
    },
    choose: async (kind: 'resend_tags' | 'verify_effect' | 'resume_effect') =>
      run.apply([await run.recover(keys.newTags, kind)]),
  }
}
type Started = Awaited<ReturnType<typeof start>>

/** Answers the `nth` read of the item's tags with `reply`, after doing `before`. */
function onRead(run: Started, nth: number, reply: ReturnType<Instead>, before = () => {}) {
  run.answer(([method]) => {
    if (method !== 'readTaggedStock' || run.reads() !== nth) {
      return undefined
    }
    before()
    return reply
  })
}

/** A run whose first tags update got no answer and whose read-back proved nothing. */
async function tagsLost({ landed }: { landed: boolean }) {
  const run = await start()
  run.answer(([method]) => {
    if (method === 'sendStockTags') {
      if (!landed) {
        run.item().tags = []
      }
      return 'drop'
    }
    return method === 'readTaggedStock' && run.updates() ? UNREADABLE : undefined
  })
  await run.apply()
  run.answer(() => undefined)
  return run
}

describe('stock-tags.service', () => {
  test('tags are set once the line is linked, and only the read-back confirms them', async () => {
    const run = await start()
    await run.apply()
    const about = run.inventory.calls
      .filter(([method, first]) => method === 'sendStockLink' || first === ITEM)
      .map(([method]) => method)
    const tagged = ['readTaggedStock', 'sendStockTags', 'readTaggedStock']
    assert.deepEqual(about.slice(0, 4), ['sendStockLink', ...tagged])
    assert.deepEqual(run.item().tags, PLANNED)
    assert.deepInclude(await run.tags(), {
      certainty: 'confirmed',
      remotePks: [ITEM],
      verification: 'matches',
    })
    await run.apply()
    assert.strictEqual(run.updates(), 1, 'a confirmed step is never sent again')
  })

  test('an update whose reply was lost is confirmed by the read-back that shows its tags', async () => {
    const run = await start()
    run.answer(([method]) => (method === 'sendStockTags' ? 'drop' : undefined))
    await run.apply()
    assert.strictEqual((await run.tags()).certainty, 'confirmed')
  })

  describe('a refused update', () => {
    // A validation plugin's error over the whole item (`InvenTreeModelSerializer.run_validation`).
    const REFUSED = { status: 400, body: { non_field_errors: ['Not allowed'] } }

    /** Refuses the update, leaving the item as it was or with someone else's tags. */
    async function refused(held: string[]) {
      const run = await start()
      run.answer(([method]) => {
        if (method !== 'sendStockTags') {
          return undefined
        }
        run.item().tags = held
        return REFUSED
      })
      await run.apply()
      return run
    }

    for (const [name, held] of [
      ['is settled without a look at the item', []],
      ['is not blamed on tags someone else then adds', ['theirs']],
    ] as const) {
      test(name, async () => {
        const run = await refused([...held])

        assert.deepInclude(await run.tags(), {
          certainty: 'none',
          rejected: true,
          conflict: null,
          verification: null,
        })
        assert.deepEqual([run.updates(), run.reads()], [1, 1])
      })
    }

    test('lets the next line go on', async () => {
      const run = await refused([])

      assert.strictEqual((await run.state(keys.stock)).certainty, 'confirmed')
      assert.strictEqual((await run.snapshot()).state, 'settled_incomplete')
    })
  })

  describe('before the first update', () => {
    test('any tag already on the item is kept, the planned ones included', async () => {
      for (const held of [['Shelf 3'], PLANNED, ['NOS']]) {
        const run = await start()
        onRead(run, 1, { status: 200, body: { pk: Number(ITEM), tags: held } })
        await run.apply()
        assert.deepInclude(await run.tags(), { certainty: 'none', conflict: 'tags_conflict' })
        assert.strictEqual(run.updates(), 0)
        assert.strictEqual((await run.state(keys.photo)).certainty, 'confirmed', 'the line goes on')
      }
    })

    test('an unreadable item waits and is tagged on a resume', async () => {
      const run = await start()
      onRead(run, 1, UNREADABLE)
      await run.apply()
      assert.deepInclude(await run.tags(), NOTHING_SENT)
      await run.choose('resume_effect')
      assert.strictEqual((await run.tags()).certainty, 'confirmed')
    })

    test('no answer at all stops the run with nothing sent', async () => {
      const run = await start()
      onRead(run, 1, 'drop')
      await run.apply()
      assert.deepInclude(await run.tags(), NOTHING_SENT)
      assert.strictEqual((await run.state(keys.stock)).certainty, 'none')
    })

    test('a deleted item ends the step without a conflict', async () => {
      const run = await start()
      onRead(run, 1, { status: 404, body: { detail: 'No StockItem matches the given query.' } })
      await run.apply()
      assert.deepInclude(await run.tags(), { ...NOTHING_SENT, targetDeleted: true })
      assert.strictEqual(run.updates(), 0)
    })
  })

  describe('the read-back', () => {
    test('of other tags settles the step as a conflict', async () => {
      for (const tags of [['NOS'], [...PLANNED, 'Shelf 3']]) {
        const run = await start()
        onRead(run, 2, { status: 200, body: { pk: Number(ITEM), tags } })
        await run.apply()
        assert.deepInclude(await run.tags(), { certainty: 'none', conflict: 'tags_conflict' })
      }
    })

    test('of a deleted item settles the step as gone', async () => {
      const run = await start()
      onRead(run, 2, { status: 404, body: { detail: 'No StockItem matches the given query.' } })
      await run.apply()
      assert.deepInclude(await run.tags(), GONE)
    })

    test('of a deleted item settles nothing when its update was never sent', async () => {
      const run = await start()
      let halted = false
      // A stop between an intent's commit and its send proves the request unsent.
      const checkpoint = async (phase: string, kind?: string) => {
        if (phase === 'intent_committed' && kind === 'create' && run.reads() === 1) {
          halted = true
          run.inventory.records.delete(`create_stock:${ITEM}`)
        }
      }
      await run.applyRun(run.context.runId, plan, [], { checkpoint }, async () => {
        if (halted) {
          halted = false
          throw new Error('stopped')
        }
      })
      assert.deepEqual([run.updates(), run.reads()], [0, 2])
      assert.deepInclude(await run.tags(), { ...NOTHING_SENT, targetDeleted: true })
    })

    test('that proves nothing leaves the step unknown and stops the next line', async () => {
      const run = await tagsLost({ landed: true })
      assert.deepInclude(await run.tags(), { certainty: 'unknown', verification: 'unavailable' })
      assert.strictEqual((await run.state(keys.stock)).certainty, 'none')
      // A resend needs a read-back that found no tags.
      await expect(run.choose('resend_tags')).rejects.toThrow('tags_not_resendable')
    })
  })

  describe('a recovery', () => {
    test('that finds the tags landed confirms them', async () => {
      const run = await tagsLost({ landed: true })
      await run.choose('verify_effect')
      assert.strictEqual((await run.tags()).certainty, 'confirmed')
      assert.strictEqual(run.updates(), 1)
    })

    test('offers a resend, not the tags as they are, while the read-back finds none', async () => {
      const run = await tagsLost({ landed: false })
      await run.choose('verify_effect')
      assert.deepInclude(await run.tags(), {
        verification: 'missing_or_changed',
        answerFacts: null,
      })
    })

    test('resends as often as a newer read-back finds no tags', async () => {
      const run = await tagsLost({ landed: false })
      run.answer(([method]) => {
        if (method !== 'sendStockTags') {
          return undefined
        }
        run.item().tags = []
        return 'drop'
      })
      await run.choose('verify_effect')
      for (const updates of [2, 3]) {
        await run.choose('resend_tags')
        assert.strictEqual(run.updates(), updates)
        assert.strictEqual((await run.tags()).verification, 'missing_or_changed')
      }
      run.answer(() => undefined)
      await run.choose('resend_tags')
      assert.strictEqual((await run.tags()).certainty, 'confirmed')
    })

    test('never writes over tags that appeared since', async () => {
      const run = await tagsLost({ landed: false })
      await run.choose('verify_effect')
      run.item().tags = ['Shelf 3']
      await run.choose('resend_tags')
      assert.deepInclude(await run.tags(), { certainty: 'none', conflict: 'tags_conflict' })
      assert.deepEqual(run.item().tags, ['Shelf 3'])
      await expect(run.choose('resend_tags')).rejects.toThrow('effect_conflict_recorded')
      assert.strictEqual(run.updates(), 1)
    })

    test('confirms the planned tags when the lost update landed after all', async () => {
      const run = await tagsLost({ landed: false })
      await run.choose('verify_effect')
      run.item().tags = PLANNED
      await run.choose('resend_tags')
      assert.strictEqual((await run.tags()).certainty, 'confirmed')
      assert.strictEqual(run.updates(), 1)
    })

    test('of an item deleted since settles the step as gone', async () => {
      const run = await tagsLost({ landed: false })
      await run.choose('verify_effect')
      run.inventory.records.delete(`create_stock:${ITEM}`)
      await run.choose('resend_tags')
      assert.deepInclude(await run.tags(), GONE)
      assert.strictEqual(run.updates(), 1)
    })
  })

  test('confirmed tags stay confirmed when their item is deleted, and say it went', async () => {
    const run = await start()
    await run.apply()
    run.inventory.records.delete(`create_stock:${ITEM}`)
    await run.choose('verify_effect')
    assert.deepInclude(await run.tags(), {
      certainty: 'confirmed',
      conflict: null,
      verification: 'missing_or_changed',
      parentDeleted: true,
    })
  })

  test('confirmed tags stay confirmed when a later check finds others', async () => {
    const run = await start()
    await run.apply()
    run.item().tags = ['Shelf 3']
    await run.choose('verify_effect')
    assert.deepInclude(await run.tags(), {
      certainty: 'confirmed',
      conflict: null,
      verification: 'missing_or_changed',
    })
  })
})
