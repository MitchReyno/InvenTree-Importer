import { strictJson } from '@invimport/contracts/json'
import { verifyBytes } from '#/db/authority.ts'
import { responsePk } from '#/execution/response.ts'
import { clock } from '#/time/clock.ts'
import { recordRow } from './answer-facts.service.ts'
import { attributedCreatePks, usablePks } from './catalogue-body.ts'
import type { SupportedCreateBody } from './effects-body.service.ts'
import { notMadeFrom } from './create-answers.ts'
import {
  closeInterruptedWrites,
  latestSend,
  recordSupportedAssessment,
  type Precondition,
} from './effects-journal.service.ts'
import type { EffectsStockOperation } from './effects-plan.ts'
import { performSupportedRequest } from './effects-request.service.ts'
import type { SupportedState } from './effects-state.service.ts'
import { freshState, recordConflict } from './order-apply.service.ts'
import { orderReadyForStock } from './order-gate.service.ts'
import { orderLinePk, orderPk, receiveWire } from './order-bodies.ts'
import { orderRecovery } from './order-recovery.ts'
import { orderRequests, type OrderWork } from './order-requests.service.ts'
import { isLineReceived } from './order-steps.ts'
import { selectSentCreateIntent } from './supported-journal.repository.ts'

type Work = OrderWork<EffectsStockOperation>
type Next = 'continue' | 'stop'

/**
 * Receives a lot's line once, then looks for the item by the lot's key unless the reply proved it.
 * The journal keeps the item the receive must make as `body`, beside the request itself.
 */
export async function sendReceive(
  work: Work,
  body: SupportedCreateBody,
  states: readonly SupportedState[],
) {
  const { context, step } = work
  const usable = usablePks(states)
  const order = orderPk(context.plan, usable)
  const line = orderLinePk(context.plan, step.operationKey, usable)
  if (order && line) {
    const request = receiveWire(context.plan, step, { line, location: String(body.location) })
    await sendAndLook(work, { order, request, body }, 'after_write')
  }
}

interface ReceiveRequest {
  order: string
  request: string
  body: SupportedCreateBody
}

async function sendAndLook(work: Work, { order, request, body }: ReceiveRequest, when: string) {
  const { deps, context, transport, step, recovery } = work
  await performSupportedRequest(
    deps,
    context,
    step,
    'create',
    { kind: 'create_stock', order, request, body },
    () => transport.sendReceive(context.plan, order, request),
    recovery,
  )
  const { own } = await freshState(work)
  if (own.certainty === 'unknown' && own.remotePks.length === 0) {
    await lookForReceived(work, when)
  }
}

/** A chosen recovery of a receive whose reply named no item. */
export async function recoverReceive(
  work: Work,
  current: SupportedState,
  states: SupportedState[],
): Promise<Next> {
  const { recovery } = work
  if (current.certainty !== 'unknown') {
    return 'continue'
  }
  if (recovery?.kind === 'verify_effect') {
    await lookForReceived(work, 'check')
    return 'continue'
  }
  if (!recovery || orderRecovery(current, states) !== recovery.kind) {
    return 'stop'
  }
  const looked = await lookForReceived(work, 'before_recovery')
  if (looked !== 'untouched') {
    return looked === 'settled' ? 'continue' : 'stop'
  }
  const fresh = await freshState(work)
  if (orderRecovery(fresh.own, fresh.states) !== recovery.kind) {
    return 'stop'
  }
  if (recovery.kind === 'settle_not_received') {
    await recordConflict(work, fresh.own.orderFacts!.unchangedBy!, 'create_not_made')
    return 'continue'
  }
  const ready = await orderReadyForStock(work, fresh.states)
  if (ready.state !== 'expected') {
    return endUnsent(work, fresh.own, ready)
  }
  await sendAndLook(work, await sentReceive(work, fresh.own), 'after_resend')
  return 'continue'
}

/**
 * Ends a lost receive that made nothing and can't be sent again as approved. It waits as long as
 * "not received" does, since the first send may still land, and the lot can then be planned again.
 */
async function endUnsent(work: Work, own: SupportedState, stopped: Precondition): Promise<Next> {
  const { sentAt } = own.orderFacts!
  const waited = sentAt !== null && clock.wallNow() >= notMadeFrom({ sentAt })
  // Something received since the look may be this lot's own, which only another look can tell.
  if (stopped.state !== 'conflict' || stopped.reason === 'order_line_received' || !waited) {
    return 'stop'
  }
  await recordConflict(work, stopped.intentId, stopped.reason)
  return 'continue'
}

/** The receive as it was first sent, which a resend repeats exactly. */
async function sentReceive({ context }: Work, own: SupportedState) {
  const [sent] = (await selectSentCreateIntent(context.pool, own, context.runId)).rows
  if (!sent) {
    throw new Error('verification_binding_unavailable')
  }
  verifyBytes(sent.request_bytes, sent.request_digest)
  return strictJson(sent.request_bytes.toString('utf8')) as unknown as ReceiveRequest
}

/**
 * Looks for what a sent receive made. Only this lot's receives give an item its key, so the item
 * holding it settles them all. With none, an untouched line says nothing was received, while one
 * with something received may be another person's, so the lot stops.
 */
async function lookForReceived(
  work: Work,
  when: string,
): Promise<'settled' | 'untouched' | 'unread'> {
  const { context, step } = work
  const requests = orderRequests(work)
  await closeInterruptedWrites(context, step, null)
  const { states } = await freshState(work)
  const attributed = attributedCreatePks(states)
  const order = orderPk(context.plan, attributed)
  const line = orderLinePk(context.plan, step.operationKey, attributed)
  if (!order || !line) {
    return 'unread'
  }

  const scan = await requests.scan(step.barcode, when)
  if (scan?.outcome.kind === 'owner') {
    return settleByOwner(work, order, scan.outcome.pk, scan.intentId, when)
  }
  if (scan?.outcome.kind !== 'unowned') {
    return 'unread'
  }
  const read = await requests.line(order, line, when, 'verify')
  if (read?.gone) {
    await recordConflict(work, read.intentId, 'order_line_differs')
    return 'settled'
  }
  if (!read?.value) {
    return 'unread'
  }
  if (!isLineReceived(read.value)) {
    return 'untouched'
  }
  // This lot's own receive may have landed between the two reads.
  const again = await requests.scan(step.barcode, `${when}_again`)
  if (again?.outcome.kind === 'owner') {
    return settleByOwner(work, order, again.outcome.pk, again.intentId, when)
  }
  if (again?.outcome.kind !== 'unowned') {
    return 'unread'
  }
  await recordConflict(work, read.intentId, 'order_line_received')
  return 'settled'
}

/** Confirms the receive by the item its key is on, or stops the lot when another record has it. */
async function settleByOwner(
  work: Work,
  order: string,
  pk: string,
  scanIntentId: string,
  when: string,
): Promise<'settled' | 'unread'> {
  const { context, step } = work
  const item = await orderRequests(work).item(pk, when)
  const row = item && recordRow(item.bytes, pk)
  const createIntentId = await latestSend(context, step)
  if (!row || !createIntentId) {
    return 'unread'
  }
  // Its amount can have changed since: someone may have used some.
  if (namedPk(row.purchase_order) !== order) {
    const own = await leftByOrder(work, order, row, when)
    if (own === null) {
      return 'unread'
    }
    if (!own) {
      await recordConflict(work, scanIntentId, 'attribution_key_taken')
      return 'settled'
    }
  }
  const { pool, runId } = context
  await recordSupportedAssessment(
    pool,
    runId,
    step.operationKey,
    item.intentId,
    createIntentId,
    'matches',
    pk,
  )
  return 'settled'
}

/**
 * Whether an item on no order is this lot's, left by an order deleted since: InvenTree keeps the
 * item and clears its order. Null when the order couldn't be read.
 */
async function leftByOrder(
  work: Work,
  order: string,
  row: Record<string, unknown>,
  when: string,
): Promise<boolean | null> {
  const { states } = await freshState(work)
  const { part, partOperationKey } = work.step
  const planned = part ?? (partOperationKey ? attributedCreatePks(states)(partOperationKey) : null)
  if (row.purchase_order !== null || planned === null || namedPk(row.part) !== planned) {
    return false
  }
  const read = await orderRequests(work).order(order, when, 'verify')
  return read?.gone || read?.value ? read.gone : null
}

function namedPk(value: unknown) {
  try {
    return responsePk(value)
  } catch {
    return null
  }
}
