import { assert, describe, test } from 'vitest'
import { orderTag } from '#/inventory/order-requests.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { SOURCE } from '#test/support/effects-run-plan.ts'
import type { Reply } from '#test/support/fake-inventory.ts'
import { ORDER_DRAFT, ORDER_SUPPLIER } from '#test/support/order-plan.ts'
import { orderRun } from '#test/support/order-run.ts'
import { orderRequests } from './order-requests.service.ts'

useSystemClock()

const TAG = orderTag(SOURCE, ORDER_DRAFT)

type Page = { count: number; results: { pk: number }[] }

/** The reads of a run's first step, each reply changed by `reply` when it answers one. */
async function reading(reply: (body: Page, read: number) => Reply | undefined = () => undefined) {
  let reads = 0
  let served: Page
  const run = await orderRun({}, ([method, asked]) => {
    if (method !== 'readOrders' || (asked as { kind: string }).kind !== 'list_tagged_orders') {
      return undefined
    }
    const { offset } = asked as { offset: number }
    const results = served.results.slice(offset, offset + 100)
    const page = { ...served, next: null, previous: null, results }
    return reply(page, reads++) ?? { status: 200, body: page }
  })
  const { deps, context, inventory, plan } = run
  const { transport } = inventory
  const [step] = plan.effects
  return {
    orders: inventory.orders,
    requests: orderRequests({ deps, context, transport, step: step!, recovery: undefined }),
    /** Lists this many copies of the order. */
    serve(count: number) {
      const order = inventory.orders.addOrder({ supplier: ORDER_SUPPLIER, tags: [TAG] })
      const results = Array.from({ length: count }, (_, n) => ({ ...order, pk: 1000 + n }))
      served = { count, results }
    },
  }
}

describe('order-requests.service', () => {
  test('a record says whether it was deleted, can’t be read, or what it is', async () => {
    const { orders, requests } = await reading()
    const held = orders.addOrder({ supplier: ORDER_SUPPLIER, supplier_reference: 'SO-1' })
    const pk = String(held.pk)
    const read = await requests.order(pk, 'first')
    assert.isFalse(read!.gone)
    assert.include(read!.value!, { pk, supplier: ORDER_SUPPLIER, number: 'SO-1' })
    orders.remove('create_order', pk)
    assert.deepInclude((await requests.order(pk, 'second'))!, { gone: true, value: null })
  })

  test('every page of a tag’s orders is read', async () => {
    const { serve, requests } = await reading()
    serve(150)
    assert.lengthOf((await requests.tagged(TAG, 'whole'))!.rows, 150)
  })

  test('a list that changed while it was read is no answer', async () => {
    const changes: ((page: Page) => Page)[] = [
      (page) => ({ ...page, count: page.count + 1 }),
      // The last row of the first page again, as when one before it was deleted.
      (page) => ({
        ...page,
        results: [{ ...page.results[0]!, pk: 1099 }, ...page.results.slice(1)],
      }),
      (page) => ({ ...page, results: [] }),
    ]
    for (const change of changes) {
      const { serve, requests } = await reading((page, read) =>
        read === 1 ? { status: 200, body: change(page) } : undefined,
      )
      serve(150)
      assert.isNull(await requests.tagged(TAG, 'whole'))
    }
  })

  test('a tag on more orders than are read is no answer', async () => {
    const { serve, requests } = await reading()
    serve(501)
    assert.isNull(await requests.tagged(TAG, 'whole'))
  })

  test('a setting is read by name, and an unreadable one is no answer', async () => {
    const { orders, requests } = await reading()
    const name = 'PURCHASEORDER_AUTO_COMPLETE'
    assert.isFalse((await requests.setting(name, 'first'))!.value)
    orders.set(name, 'sometimes')
    assert.isNull(await requests.setting(name, 'second'))
  })
})
