import type { Instead } from './fake-inventory.ts'
import { orderRun } from './order-run.ts'

export type OrderRun = Awaited<ReturnType<typeof orderRun>>
type Orders = OrderRun['inventory']['orders']

/** Changes InvenTree once the order is placed, just before its stock is written, and applies. */
export async function changedBeforeStock(
  change: (orders: Orders) => unknown,
  order: Parameters<typeof orderRun>[0] = {},
) {
  let changed = false
  const run = await orderRun(order, ([method]) => {
    if (method === 'scanOwnKey' && !changed) {
      changed = true
      change(run.inventory.orders)
    }
    return undefined
  })
  await run.apply()
  const writes = run.writes()
  const stockWritten = writes.includes('sendReceive') || writes.includes('create_stock')
  return { end: (await run.ends(run.keys.stock))[0], stockWritten, run }
}

export const receives = (run: OrderRun) => run.writes().filter((write) => write === 'sendReceive')

/** Loses the reply to a receive that landed. */
export const lostReceive: Instead = ([method]) => (method === 'sendReceive' ? 'drop' : undefined)

/** A run whose receive never reached InvenTree. */
export async function unsentReceive() {
  const run = await orderRun()
  run.inventory.refuse('sendReceive', 'drop')
  const { state } = await run.apply()
  if (state !== 'recovery_required') {
    throw new Error(`the receive was not lost: ${state}`)
  }
  return run
}
