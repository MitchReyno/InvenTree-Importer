import { assert, describe, test } from 'vitest'
import { NEWEST_STOCK_PAGE, type inventoryTransport } from '#/inventory/transport.ts'
import { fakeExecutor, RUN } from '#test/support/fake-executor.ts'
import { EXISTING_PART } from '#test/support/effects-run-plan.ts'
import { deletedReply, type Reply } from '#test/support/fake-inventory.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import { readMatchingStock, type LostStock } from './matching-stock.service.ts'

const { plan } = newRecordsPlan({ version: 5, makes: 'stock' })
const STEP = plan.operations[0]!
const LINE = { part: EXISTING_PART, location: '43', quantity: 2.5, batch: '' }
const lost: LostStock = {
  version: plan.version,
  request: Buffer.from(
    JSON.stringify({ kind: 'create_stock', body: { ...LINE, quantity: '2.5' } }),
  ),
  sentAt: new Date('2026-01-02T10:00:00.000Z'),
  heldBefore: new Set(),
  ruledOut: new Set(['7003']),
}

/** Looks through these items as InvenTree would list and answer them. */
async function look({
  items = {},
  most = 100,
  whole = false,
  list,
  part = { status: 200, body: { pk: EXISTING_PART } },
}: {
  items?: Record<string, object | Reply>
  most?: number
  whole?: boolean
  list?: Reply
  part?: Reply
} = {}) {
  const db = fakeExecutor({ plan })
  const asked: string[] = []
  const row = (pk: string) => ({ pk, ...LINE, creation_date: '2026-01-02 10:01', ...items[pk] })
  const answer = ({ kind, offset, pk }: Record<string, string>): Reply => {
    if (kind === 'get_part') {
      return part
    }
    if (kind === 'get_stock') {
      const item = items[pk!]!
      return 'status' in item && 'body' in item ? item : { status: 200, body: row(pk!) }
    }
    const pks = Object.keys(items).slice(Number(offset), Number(offset) + NEWEST_STOCK_PAGE)
    return list ?? { status: 200, body: { results: pks.map((key) => row(key)) } }
  }
  const found = await readMatchingStock(
    async ({ specification }) => {
      const { kind, pk = '' } = specification as Record<string, string>
      asked.push(pk ? `${kind} ${pk}` : kind!)
      const { status, body } = answer(specification as Record<string, string>)
      const bytes = Buffer.from(JSON.stringify(body))
      return { status, bytes, intentId: `read ${pk}` } as never
    },
    { pool: db.pool, runId: RUN.runId, plan, health: async () => undefined },
    {} as ReturnType<typeof inventoryTransport>,
    STEP,
    lost,
    { most, whole },
  )
  return { asked, found: found && found.map(({ pk }) => pk) }
}

const many = (count: number) =>
  Object.fromEntries(Array.from({ length: count }, (_, n) => [String(8000 + n), {}]))

describe('matching-stock.service', () => {
  test('gives the items that may be the one sent, each by its own read', async () => {
    const { asked, found } = await look({
      items: {
        7001: {},
        7002: { quantity: 9 },
        7003: {},
        7004: { creation_date: '2025-12-01 09:00' },
      },
    })
    assert.deepEqual(found, ['7001'])
    assert.deepEqual(asked, ['list_newest_stock', 'get_stock 7001'])
  })

  test('an item deleted since it was listed is left out; one that can’t be read fails the look', async () => {
    assert.deepEqual((await look({ items: { 7001: deletedReply('create_stock') } })).found, [])
    assert.isNull((await look({ items: { 7001: { status: 503, body: {} } } })).found)
  })

  test('looks no further than it is told, and a whole look then fails', async () => {
    const items = many(60)
    assert.lengthOf((await look({ items, most: 50 })).found!, 50)
    assert.isNull((await look({ items, most: 50, whole: true })).found)
    assert.lengthOf((await look({ items, most: 75, whole: true })).found!, 60)
  })

  test('a list InvenTree refuses is empty only when the Part itself is gone', async () => {
    const list = { status: 400, body: { part: ['Select a valid choice.'] } }
    assert.isNull((await look({ list })).found)
    assert.deepEqual((await look({ list, part: deletedReply('create_part') })).found, [])
    assert.isNull((await look({ list, part: { status: 404, body: {} } })).found)
    assert.isNull((await look({ list: { status: 200, body: [] } })).found)
  })
})
