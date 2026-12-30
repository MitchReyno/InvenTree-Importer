import type { OrderSetting } from '#/inventory/order-requests.ts'
import { attributedCreatePks } from './catalogue-body.ts'
import type { Precondition } from './effects-journal.service.ts'
import type { EffectsStockOperation } from './effects-plan.ts'
import type { SupportedState } from './effects-state.service.ts'
import {
  hasEnded,
  isLineReceived,
  isReceivedLot,
  lineDifference,
  orderLotOf,
} from './order-steps.ts'
import { lotSupplierPartPk, orderLinePk, orderPk, orderSupplierPk } from './order-bodies.ts'
import { orderRequests, type OrderWork } from './order-requests.service.ts'

const READY: Precondition = { state: 'expected' }
const UNREAD: Precondition = { state: 'unavailable' }

/**
 * Reads the order again before something is written to it. Someone can have moved it to another
 * status, or given it another supplier, since the round was approved.
 */
export async function orderTakes(
  work: OrderWork,
  states: readonly SupportedState[],
  /** `placed` for a receive; `any` for stock that only names the order, complete or not. */
  needed: 'open' | 'placed' | 'any' = 'open',
): Promise<Precondition> {
  const { plan } = work.context
  const created = attributedCreatePks(states)
  const pk = orderPk(plan, created)
  if (!pk) {
    return UNREAD
  }
  const reply = await orderRequests(work).order(pk, 'before_write')
  if (reply?.gone) {
    return { state: 'ruled_out' }
  }
  const order = reply?.value
  if (!order) {
    return UNREAD
  }
  const { intentId } = reply
  if (order.supplier === null || order.supplier !== orderSupplierPk(plan, created)) {
    return { state: 'conflict', reason: 'order_differs', intentId }
  }
  const closed =
    hasEnded(order) ||
    order.status === 'on_hold' ||
    (order.status === 'complete' && needed !== 'any') ||
    (order.status === 'pending' && needed === 'placed')
  return closed ? { state: 'conflict', reason: 'order_status_changed', intentId } : READY
}

/**
 * Reads again what a lot's stock needs of its order: the order, the lot's line, and before a receive
 * the settings that would change what InvenTree does with it.
 */
export async function orderReadyForStock(
  work: OrderWork<EffectsStockOperation>,
  states: readonly SupportedState[],
): Promise<Precondition> {
  const { plan } = work.context
  const { operationKey } = work.step
  const lot = orderLotOf(plan, operationKey)
  if (!lot) {
    return READY
  }
  const received = isReceivedLot(plan, operationKey)
  const order = await orderTakes(work, states, received ? 'placed' : lot.line ? 'open' : 'any')
  if (order.state !== 'expected' || !lot.line) {
    return order
  }
  const line = await lineUntouched(work, states)
  if (line.state !== 'expected' || !received) {
    return line
  }
  const part = await partReceivable(work, states)
  return part.state === 'expected' ? settingsAllow(work, states) : part
}

/** Whether the lot's line is still what was approved, with nothing received on it. */
async function lineUntouched(
  work: OrderWork<EffectsStockOperation>,
  states: readonly SupportedState[],
): Promise<Precondition> {
  const { plan } = work.context
  const { operationKey } = work.step
  // A record found changed by a check is still read here, or a lost receive on it could never end.
  const created = attributedCreatePks(states)
  const [order, pk] = [orderPk(plan, created), orderLinePk(plan, operationKey, created)]
  if (!order || !pk) {
    return UNREAD
  }
  const reply = await orderRequests(work).line(order, pk, 'before_write')
  if (reply?.gone) {
    return { state: 'ruled_out' }
  }
  const held = reply?.value
  if (!held) {
    return UNREAD
  }
  const { intentId } = reply
  if (isLineReceived(held)) {
    return { state: 'conflict', reason: 'order_line_received', intentId }
  }
  const supplierPart = lotSupplierPartPk(plan, operationKey, created)
  const asked = { ...orderLotOf(plan, operationKey)!.line!, supplierPart }
  return lineDifference(held, asked)
    ? { state: 'conflict', reason: 'order_line_differs', intentId }
    : READY
}

/**
 * InvenTree marks a virtual Part's line received and makes no stock. Preparation reads a Part it
 * already has; one this run made takes InvenTree's own default.
 */
async function partReceivable(
  work: OrderWork<EffectsStockOperation>,
  states: readonly SupportedState[],
): Promise<Precondition> {
  const { partOperationKey } = work.step
  const part = partOperationKey ? attributedCreatePks(states)(partOperationKey) : null
  if (!part) {
    return partOperationKey ? UNREAD : READY
  }
  const reply = await orderRequests(work).part(part, 'before_receive')
  if (!reply?.value) {
    return reply?.gone ? { state: 'ruled_out' } : UNREAD
  }
  return reply.value.virtual
    ? { state: 'conflict', reason: 'part_virtual', intentId: reply.intentId }
    : READY
}

/**
 * Stops a receive InvenTree's settings would now make something else of: it would complete an order
 * the round leaves open or couldn't add every line to, or convert the lot's price.
 */
async function settingsAllow(
  work: OrderWork<EffectsStockOperation>,
  states: readonly SupportedState[],
): Promise<Precondition> {
  const order = work.context.plan.purchaseOrder!
  const { line } = orderLotOf(work.context.plan, work.step.operationKey)!
  const requests = orderRequests(work)

  const setting = (name: OrderSetting) => requests.setting(name, 'before_receive')

  const changed = (intentId: string): Precondition => ({
    state: 'conflict',
    reason: 'order_settings_changed',
    intentId,
  })

  const completes = await setting('PURCHASEORDER_AUTO_COMPLETE')
  if (!completes) {
    return UNREAD
  }
  const missingLine = states.some(
    ({ kind, certainty }) => kind === 'create_order_line' && certainty !== 'confirmed',
  )
  const leftOpen = !order.finishes && !order.autoComplete
  if (completes.value === true && (leftOpen || missingLine)) {
    return changed(completes.intentId)
  }
  if (!line!.currency) {
    return READY
  }
  const converts = await setting('PURCHASEORDER_CONVERT_CURRENCY')
  if (converts?.value !== true) {
    return converts ? READY : UNREAD
  }
  const own = await setting('INVENTREE_DEFAULT_CURRENCY')
  if (!own) {
    return UNREAD
  }
  return own.value === line!.currency ? READY : changed(own.intentId)
}
