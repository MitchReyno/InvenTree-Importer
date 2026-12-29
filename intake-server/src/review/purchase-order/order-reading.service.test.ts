import type { Pool } from 'pg'
import { assert, beforeEach, describe, test } from 'vitest'
import { manualClock, useClock } from '#test/support/clocks.ts'
import { EXISTING_PART, SOURCE, id } from '#test/support/effects-run-plan.ts'
import { listReadJournal } from '#test/support/list-read-journal.ts'
import { ORDER_DRAFT } from '#test/support/order-plan.ts'
import { heldLine, heldOrder, orderInput, requestedLot } from '#test/support/order-round.ts'
import type { HeldLine, HeldOrder, OrderReader } from '#/inventory/order-reads.ts'
import { orderTag } from '#/inventory/order-requests.ts'
import { LIST_MAX_TIMEOUT_MS } from '#/inventory/transport.ts'
import type { MatchListResult } from '#/inventory/match-reads.ts'
import type { OrderRequest } from './order-facts.ts'
import { readOrder } from './order-reading.service.ts'

const SCOPE = { batchId: id(1), commandId: id(2) }
const DEADLINE = 30_000
const unavailable = { kind: 'unavailable', reason: 'transport' } as const

interface Held {
  orders?: HeldOrder[]
  /** The orders with the batch's tag, by pk. */
  tagged?: string[]
  lines?: Record<string, HeldLine[]>
  purchaseable?: boolean
  missingPart?: boolean
  /** A page of lines changed as it is sent. */
  page?: (result: MatchListResult<HeldLine>, offset: number) => MatchListResult<HeldLine>
  /** Reads that fail, by the first word asked. */
  fails?: string
}

/** InvenTree with these orders, and what was asked of it, in order. */
function inventree(held: Held = {}) {
  const asked: string[] = []
  const { orders = [], lines = {}, page = (result) => result } = held
  // The transport refuses a read given longer than this.
  const answer = <T>(name: string, value: T, timeoutMs = LIST_MAX_TIMEOUT_MS) => {
    assert.isAtMost(timeoutMs, LIST_MAX_TIMEOUT_MS)
    asked.push(name)
    return name.split(' ')[0] === held.fails ? unavailable : value
  }
  const listed = <T>(rows: T[], offset = 0) => ({
    kind: 'found' as const,
    count: rows.length,
    rows: rows.slice(offset, offset + 100),
  })
  const record = <T>(value: T | undefined) =>
    value ? { kind: 'found' as const, value } : { kind: 'not_found' as const }
  const reader: OrderReader = {
    setting: async (setting, timeoutMs) => {
      const value = setting === 'INVENTREE_DEFAULT_CURRENCY' ? 'AUD' : setting.includes('AUTO')
      return answer(`setting ${setting}`, record({ setting, value }), timeoutMs)
    },
    order: async (pk, timeoutMs) =>
      answer(`order ${pk}`, record(orders.find((order) => order.pk === pk)), timeoutMs),
    orders: async (read, timeoutMs) =>
      read.kind === 'list_tagged_orders'
        ? answer(
            `tag ${read.tag}`,
            listed(orders.filter(({ pk }) => held.tagged?.includes(pk))),
            timeoutMs,
          )
        : answer(
            `number ${read.search}`,
            listed(orders.filter(({ supplier }) => supplier === read.supplier)),
            timeoutMs,
          ),
    lines: async ({ order, offset }, timeoutMs) =>
      answer(`lines ${order}`, page(listed(lines[order] ?? [], offset), offset), timeoutMs),
    part: async (pk) => {
      const flags = { pk, virtual: false, purchaseable: held.purchaseable ?? true }
      return answer(`part ${pk}`, record(held.missingPart ? undefined : flags))
    },
    supplierParts: async ({ part }, timeoutMs) =>
      answer(
        `supplier_parts ${part}`,
        listed([{ pk: '5', sku: 'A', pack: '1', packaging: null }]),
        timeoutMs,
      ),
  }
  return { reader, asked }
}

const { request: NEW } = orderInput()
const PRIOR = { runId: id(901), intentId: id(902), pk: '12' }
const MADE: OrderRequest = {
  ...NEW,
  ask: { ...NEW.ask!, prior: PRIOR },
  made: [{ draftId: ORDER_DRAFT, pk: '12' }],
}

async function reading(held: Held = {}, request = NEW, deadline = DEADLINE) {
  const { reader, asked } = inventree(held)
  const journal = listReadJournal()
  const pool = journal.pool as unknown as Pool
  const read = await readOrder(pool, reader, SCOPE, request, SOURCE, deadline)
  return { read, asked, journal }
}

describe('order-reading.service', () => {
  beforeEach((t) => {
    useClock(t, manualClock(0).clock)
  })

  test('a new order is looked for by its tag and number, with its Parts’ supplier parts', async () => {
    const { read, asked, journal } = await reading()
    assert.sameMembers(asked, [
      'setting PURCHASEORDER_AUTO_COMPLETE',
      'setting PURCHASEORDER_CONVERT_CURRENCY',
      'setting PURCHASEORDER_REQUIRE_RESPONSIBLE',
      'setting INVENTREE_DEFAULT_CURRENCY',
      `tag ${orderTag(SOURCE, ORDER_DRAFT)}`,
      'number SO-1',
      `part ${EXISTING_PART}`,
      `supplier_parts ${EXISTING_PART}`,
    ])
    assert.deepEqual(read, {
      settings: {
        autoComplete: true,
        convertsCurrency: false,
        needsResponsible: false,
        defaultCurrency: 'AUD',
      },
      current: { state: 'none' },
      others: [],
      sameNumber: [],
      parts: {
        [EXISTING_PART]: {
          virtual: false,
          purchaseable: true,
          supplierParts: [{ pk: '5', sku: 'A', pack: '1', packaging: null }],
        },
      },
    })
    assert.lengthOf(journal.results, asked.length)
    for (const { subject_kind, lot_id } of journal.intents) {
      assert.deepEqual([subject_kind, lot_id], ['purchase_order', SCOPE.batchId])
    }
  })

  test('a number InvenTree wouldn’t keep isn’t looked for', async () => {
    const { ask } = NEW
    const numbered = { ...NEW, ask: { ...ask!, spec: { ...ask!.spec, number: '9'.repeat(120) } } }
    const { read, asked } = await reading({}, numbered)
    assert.isEmpty(read!.sameNumber)
    assert.isFalse(asked.some((name) => name.startsWith('number')))
  })

  test('a made order is read before its lines, and its number isn’t looked for', async () => {
    const order = heldOrder()
    const { read, asked } = await reading({ orders: [order], lines: { 12: [heldLine(2)] } }, MADE)
    assert.deepEqual(read!.current, { state: 'held', byTag: false, order, lines: [heldLine(2)] })
    assert.isBelow(asked.indexOf('order 12'), asked.indexOf('lines 12'))
    assert.notInclude(asked.join(), 'number')
    assert.isEmpty(read!.others)
  })

  test('one it made that is gone was deleted, and its lines aren’t asked for', async () => {
    const { read, asked } = await reading({}, MADE)
    assert.deepEqual(read!.current, { state: 'deleted' })
    assert.notInclude(asked, 'lines 12')
  })

  test('one order with the tag is the batch’s; two are neither’s', async () => {
    const orders = [heldOrder(), heldOrder({ pk: '13', reference: 'PO-0013' })]
    const one = await reading({ orders, tagged: ['13'] })
    assert.deepInclude(one.read!.current, { state: 'held', byTag: true, order: orders[1] })
    const two = await reading({ orders, tagged: ['12', '13'] })
    assert.deepEqual(two.read!.current, {
      state: 'several',
      references: ['PO-0012', 'PO-0013'],
    })
  })

  test('orders made before this one are read too, but for those since deleted', async () => {
    const orders = [heldOrder(), heldOrder({ pk: '9', status: 'cancelled' })]
    const made = ['12', '9', '8'].map((pk, n) => ({ draftId: id(50 + n), pk }))
    const lines = { 9: [heldLine(3)] }
    const { read } = await reading({ orders, lines }, { ...MADE, made })
    assert.deepEqual(read!.others, [{ order: orders[1]!, lines: [heldLine(3)] }])
  })

  test('with the setting off only the orders it made are read, and with none nothing is', async () => {
    const off = { ...MADE, ask: null }
    const { read, asked } = await reading({ orders: [heldOrder()] }, off)
    assert.deepEqual(asked, ['order 12', 'lines 12'])
    assert.include(read!, { settings: null })
    assert.lengthOf(read!.others, 1)

    const never = await reading({}, { ...off, made: [] })
    assert.isEmpty(never.asked)
    assert.isEmpty(never.read!.others)
  })

  test('a round of lots from other suppliers reads no order but those made', async () => {
    const lots = [requestedLot(2, { onOrder: false })]
    const { read, asked } = await reading({ orders: [heldOrder()] }, { ...MADE, lots })
    assert.deepEqual(asked, ['order 12', 'lines 12'])
    assert.deepEqual(read!.current, { state: 'none' })
  })

  test('a Part InvenTree doesn’t buy, or a supplier not made yet, has no supplier parts to ask for', async () => {
    const unbought = await reading({ purchaseable: false })
    assert.isEmpty(unbought.read!.parts[EXISTING_PART]!.supplierParts)
    assert.notInclude(unbought.asked.join(), 'supplier_parts')

    const drafted = await reading({}, { ...NEW, ask: { ...NEW.ask!, supplierPk: null } })
    assert.notInclude(drafted.asked.join(), 'supplier_parts')
    assert.notInclude(drafted.asked.join(), 'number')
    assert.isNotNull(drafted.read)
  })

  test('nothing is planned when any read fails', async () => {
    const orders = [heldOrder()]
    for (const fails of ['setting', 'tag', 'number', 'part', 'supplier_parts']) {
      assert.isNull((await reading({ fails })).read, fails)
    }
    for (const fails of ['order', 'lines']) {
      assert.isNull((await reading({ orders, fails }, MADE)).read, fails)
    }
    assert.isNull((await reading({ missingPart: true })).read)
    const none = await readOrder({} as Pool, undefined, SCOPE, NEW, SOURCE, DEADLINE)
    assert.isNull(none)
  })

  test('a read once the time is up is kept as unavailable, unsent', async () => {
    const { read, asked, journal } = await reading({}, NEW, 0)
    assert.isNull(read)
    assert.isEmpty(asked)
    assert.isNotEmpty(journal.results)
    assert.isTrue(journal.results.every(({ outcome }) => outcome === 'unavailable'))
  })

  describe('an order’s lines over several pages', () => {
    const many = (count: number) =>
      Array.from({ length: count }, (_, n) => heldLine(n, { pk: String(1000 + n) }))
    const readLines = (count: number, page?: Held['page']) =>
      reading({ orders: [heldOrder()], lines: { 12: many(count) }, ...(page && { page }) }, MADE)

    test('all are read, up to five hundred', async () => {
      const { read } = await readLines(500)
      assert.lengthOf(read!.current.state === 'held' ? read!.current.lines : [], 500)
      assert.isNull((await readLines(501)).read)
    })

    test('a list that changes while it is read is unread', async () => {
      const second = (change: Partial<{ count: number; rows: HeldLine[] }>) =>
        readLines(150, (result, offset) =>
          offset ? ({ ...result, ...change } as typeof result) : result,
        )
      assert.isNull((await second({ count: 151 })).read)
      assert.isNull((await second({ rows: [] })).read)
      assert.isNull((await second({ rows: many(50) })).read)
    })
  })
})
