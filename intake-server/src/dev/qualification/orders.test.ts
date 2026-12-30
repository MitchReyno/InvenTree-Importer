import { assert, describe, expect, test } from 'vitest'
import type { TestHooks } from '@invimport/test-kit'
import type { AppOptions } from '#test/support/qualification-app.ts'
import { qualificationWorld } from '#test/support/qualification-world.ts'
import type { FrontDoor } from './front-door.ts'
import {
  completesItself,
  largestFile,
  lostReplies,
  missingNumbers,
  ORDER_WRITES,
  twoRounds,
} from './orders.ts'
import type { Relay } from './relay.ts'

describe('orders', () => {
  const PART = '9'
  const AUTO_COMPLETE = 'PURCHASEORDER_AUTO_COMPLETE'

  /** An InvenTree whose Part has a number from the supplier the orders are made with. */
  function world(t: TestHooks, options: AppOptions = {}) {
    const given = qualificationWorld(t, options)
    given.server.add('company/part', { part: Number(PART), supplier: 3, SKU: 'S-abc' })
    return given
  }

  test('two rounds share one order, which the second completes', async (t) => {
    const { server, tools, wrong } = world(t)
    const pk = await twoRounds(tools, PART)
    assert.deepEqual(wrong(), [])
    assert.deepEqual(
      server.table('order/po').map((order) => [String(order.pk), order.status]),
      [[pk, 30]],
    )
  })

  test('an order InvenTree closes between the rounds is a failure', async (t) => {
    const { server, tools, wrong } = world(t)
    server.settings.set(AUTO_COMPLETE, true)
    await twoRounds(tools, PART)
    const setting = 'InvenTree leaves an order open until it is completed'
    assert.deepInclude(wrong(), ['failed', setting])
    assert.deepInclude(wrong(), ['failed', 'the order is placed and stays open'])
  })

  test('a zip sent again, or without the photos, is a failure', async (t) => {
    const holds = ['writer', 'reader'].map((who) => [
      'failed',
      `it holds the batch’s photos, as the ${who}`,
    ])
    const again = world(t, { archive: 'again' })
    await twoRounds(again.tools, PART)
    assert.deepEqual(again.wrong(), [['failed', 'the order has one archive']])

    const empty = world(t, { archive: 'empty' })
    await twoRounds(empty.tools, PART)
    assert.deepEqual(empty.wrong(), [...holds, ...holds])
  })

  test('the largest file is sent as a zip, and how long it took is noted', async (t) => {
    const { server, tools, report, wrong } = world(t)
    await largestFile(tools, '5')
    assert.deepEqual(wrong(), [])
    assert.strictEqual(report.findings().length, 1)
    const [file] = server.files.values()
    assert.strictEqual(file!.length, 10 * 1024 * 1024)
  })

  test('each choice for a missing number does as it says', async (t) => {
    const { server, tools, wrong } = world(t)
    await missingNumbers(tools, PART)
    assert.deepEqual(wrong(), [])
    assert.deepEqual(
      server.table('order/po-line').map(({ received }) => received),
      [0],
    )
  })

  test('automatic completion is put back as it was, even when the check stops', async (t) => {
    for (const before of [true, false]) {
      const given = world(t)
      given.server.settings.set(AUTO_COMPLETE, before)
      const about = { admin: given.admin, say: () => undefined }
      await completesItself(given.tools, PART, about)
      assert.deepEqual(given.wrong(), [])
      assert.strictEqual(given.server.settings.get(AUTO_COMPLETE), before)

      const blocked = Array.from({ length: 100 }, () => ['stuck'])
      const stops = world(t, { blocked })
      stops.server.settings.set(AUTO_COMPLETE, before)
      await expect(
        completesItself(stops.tools, PART, { admin: stops.admin, say: () => undefined }),
      ).rejects.toThrow('stuck')
      assert.strictEqual(stops.server.settings.get(AUTO_COMPLETE), before)
    }
  })

  test('a setting that can’t be put back is said to be left, with what stopped the check', async (t) => {
    const blocked = Array.from({ length: 100 }, () => ['stuck'])
    const { admin, report, tools } = world(t, { blocked })
    const said: string[] = []
    let sent = 0
    const refuses: typeof admin = {
      ...admin,
      async send(...request) {
        sent += 1
        return sent > 1 ? Promise.reject(new Error('no answer')) : admin.send(...request)
      },
    }
    await expect(
      completesItself(tools, PART, { admin: refuses, say: (line) => said.push(line) }),
    ).rejects.toThrow('stuck')
    assert.match(said.at(-1)!, /may still be on; it was off before/)
    assert.strictEqual(report.findings().at(-1)!.outcome, 'failed')
  })

  const door = (
    { simulated }: ReturnType<typeof qualificationWorld>,
    lost: Relay['lost'],
  ): FrontDoor => ({
    run: async (command) => ({ ps: 'proxy', port: '127.0.0.1:1' })[command!] ?? '',
    async openRelay() {
      simulated.loseNotes(true)
      return { port: 1, lost, close: async () => simulated.loseNotes(false) }
    },
    answering: async () => true,
    say: () => undefined,
  })

  const every = ORDER_WRITES.map(({ name }) => ({ name, status: 201 }))

  test('a lost note is named and the rest resumed, with nothing made twice', async (t) => {
    const given = world(t)
    await lostReplies(given.tools, PART, door(given, every))
    assert.deepEqual(given.wrong(), [])
    assert.lengthOf(given.server.table('note'), 1)
  })

  test('a write that didn’t land, or whose reply arrived, is a failure', async (t) => {
    const refused = every.with(2, { ...every[2]!, status: 400 })
    for (const lost of [refused, every.slice(1)]) {
      const given = world(t)
      await lostReplies(given.tools, PART, door(given, lost))
      assert.deepEqual(given.wrong(), [['failed', 'the first reply to each write was lost']])
    }
  })
})
