import type { SupportedConflictReason } from '#/execution/schema.ts'
import { attributedCreatePks } from './catalogue-body.ts'
import { supportedCreateBody, type SupportedCreateBody } from './effects-body.service.ts'
import {
  closeInterruptedWrites,
  latestSend,
  recordFoundEffect,
  recordSupportedAssessment,
  recordSupportedConflict,
} from './effects-journal.service.ts'
import type { EffectOperation } from './effects-plan.ts'
import { performSupportedRequest } from './effects-request.service.ts'
import { supportedStates, type SupportedState } from './effects-state.service.ts'
import { orderCreateBody, orderPk, orderSupplierPk } from './order-bodies.ts'
import { orderTakes } from './order-gate.service.ts'
import { orderRecovery } from './order-recovery.ts'
import { orderRequests, type OrderWork } from './order-requests.service.ts'
import { isKeyedCreate, lineDifference, orderDifference } from './order-steps.ts'
import { stockCreateWire } from './stock-line-details.ts'

type Work = OrderWork<EffectOperation>
type Next = 'continue' | 'stop'

export const otherUnknown = (states: readonly SupportedState[], operationKey: string) =>
  states.some((item) => item.certainty === 'unknown' && item.operationKey !== operationKey)

/** The step's state from the journal as it is now. */
export async function freshState({ context, step }: OrderWork) {
  const states = await supportedStates(context.pool, context.runId, context.plan)
  return { states, own: states.find((state) => state.operationKey === step.operationKey)! }
}

export function recordConflict(work: OrderWork, intentId: string, reason: SupportedConflictReason) {
  const { pool, runId } = work.context
  return recordSupportedConflict(pool, runId, work.step.operationKey, intentId, reason)
}

/** Creates the order or one of its lines, or issues or completes the order. */
export function applyOrderStep(
  work: Work,
  current: SupportedState,
  states: SupportedState[],
): Promise<Next> {
  return isKeyedCreate(work.step.kind)
    ? applyKeyedCreate(work, current, states)
    : applyOrderAction(work, current, states)
}

/**
 * Creates a record that carries a key of the app's own. InvenTree takes the same create twice, so
 * the key is looked for just before the send, and again after a reply that doesn't confirm it.
 */
async function applyKeyedCreate(
  work: Work,
  current: SupportedState,
  states: SupportedState[],
): Promise<Next> {
  const { deps, context, transport, step, recovery } = work
  if (current.conflict || current.certainty === 'confirmed') {
    return 'continue'
  }
  if (current.certainty === 'unknown') {
    if (recovery?.kind !== 'verify_effect') {
      return 'stop'
    }
    await findKeyedRecord(work, 'check')
    return 'continue'
  }
  if (otherUnknown(states, step.operationKey)) {
    return 'stop'
  }
  const body = await supportedCreateBody(context.pool, context.runId, context.plan, step)
  if (current.dependencyUnconfirmed || !body) {
    return 'continue'
  }
  if (step.kind === 'create_order_line') {
    const ready = await orderTakes(work, states)
    if (ready.state === 'unavailable') {
      return 'stop'
    }
    if (ready.state === 'conflict') {
      await recordConflict(work, ready.intentId, ready.reason)
    }
    if (ready.state !== 'expected') {
      return 'continue'
    }
  }
  const found = await findKeyedRecord(work, 'before_write')
  if (found !== 'absent') {
    return found === 'settled' ? 'continue' : 'stop'
  }
  const kind = step.kind as 'create_order' | 'create_order_line'
  await performSupportedRequest(
    deps,
    context,
    step,
    'create',
    { kind, body },
    () => transport.sendSupported(context.plan, kind, stockCreateWire(body)),
    recovery,
  )
  if ((await freshState(work)).own.certainty === 'unknown') {
    await findKeyedRecord(work, 'after_write')
  }
  return 'continue'
}

/**
 * Looks for the order by its tag, or for the line by its reference, and settles the step by what it
 * finds. `absent` when InvenTree has none: a line it refused is then certainly not there, while a
 * lost create may still land.
 */
export async function findKeyedRecord(
  work: Work,
  when: string,
): Promise<'settled' | 'absent' | 'unread'> {
  const { context, step } = work
  const { pool, runId, plan } = context
  await closeInterruptedWrites(context, step, null)
  const { own, states } = await freshState(work)
  const body = orderCreateBody(plan, step, attributedCreatePks(states))
  if (!body) {
    return 'unread'
  }
  const sent = own.createIntentId !== null
  const requests = orderRequests(work)
  const isLine = step.kind === 'create_order_line'
  const order = String(body.order)

  const found = isLine
    ? await requests
        .lines(order, when)
        .then(
          (read) =>
            read && { ...read, rows: read.rows.filter((row) => row.reference === body.reference) },
        )
    : await requests.tagged(String((body.tags as string[])[0]), when)
  if (!found) {
    return isLine && sent && (await orderGone(work, own, order, when)) ? 'settled' : 'unread'
  }
  const [first, ...more] = found.rows
  if (!first) {
    if (isLine && own.orderFacts?.refused) {
      await recordConflict(work, found.intentId, 'create_not_made')
      return 'settled'
    }
    return 'absent'
  }
  if (more.length) {
    await recordConflict(work, found.intentId, isLine ? 'order_line_differs' : 'order_not_unique')
    return 'settled'
  }

  const purpose = sent ? 'verify' : 'read'
  const read = isLine
    ? await requests.line(order, first.pk, when, purpose)
    : await requests.order(first.pk, when, purpose)
  if (!read?.value) {
    return 'unread'
  }
  const differs =
    'received' in read.value
      ? lineDifference(read.value, askedLine(body))
      : orderDifference(read.value, askedOrder(body))
  if (differs) {
    await recordConflict(work, read.intentId, isLine ? 'order_line_differs' : 'order_differs')
  } else if (own.createIntentId) {
    await recordSupportedAssessment(
      pool,
      runId,
      step.operationKey,
      read.intentId,
      own.createIntentId,
      'matches',
      first.pk,
    )
  } else {
    await recordFoundEffect(context, step, read.intentId, first.pk)
  }
  return 'settled'
}

/** InvenTree lists no lines for a deleted order, and deletes them with it, so a lost one ends. */
async function orderGone(work: Work, own: SupportedState, order: string, when: string) {
  const read = await orderRequests(work).order(order, when, 'verify')
  if (read?.gone) {
    const reason = own.orderFacts?.refused ? 'create_not_made' : 'own_record_missing'
    await recordConflict(work, read.intentId, reason)
  }
  return Boolean(read?.gone)
}

const textOrNull = (value: SupportedCreateBody[string] | undefined) =>
  typeof value === 'string' ? value : null

const askedOrder = (body: SupportedCreateBody) => ({
  supplier: textOrNull(body.supplier),
  number: textOrNull(body.supplier_reference),
  date: textOrNull(body.creation_date),
})

const askedLine = (body: SupportedCreateBody) => ({
  supplierPart: textOrNull(body.part),
  quantity: String(body.quantity),
  price: textOrNull(body.purchase_price),
  currency: textOrNull(body.purchase_price_currency),
})

/** Each action, and the statuses it moves an order between. */
const ACTIONS = {
  issue_order: { action: 'issue', from: 'pending', to: 'placed' },
  complete_order: { action: 'complete', from: 'placed', to: 'complete' },
} as const

/**
 * Issues or completes the order. Its reply proves nothing: a read of the order's status does, and
 * one made just before the send may find it done already, by InvenTree itself or by someone.
 */
async function applyOrderAction(
  work: Work,
  current: SupportedState,
  states: SupportedState[],
): Promise<Next> {
  const { deps, context, transport, step, recovery } = work
  const pk = current.remotePks[0] ?? orderPk(context.plan, attributedCreatePks(states))
  if (current.conflict || !pk) {
    return 'continue'
  }
  if (recovery?.kind === 'verify_effect') {
    await settleByStatus(work, pk, 'check')
    return 'continue'
  }
  if (current.certainty === 'confirmed') {
    return 'continue'
  }
  const chosen = recovery?.kind === 'resend_order_action' || recovery?.kind === 'leave_order_as_is'
  if (chosen && orderRecovery(current, states) !== recovery.kind) {
    return 'stop'
  }
  if (recovery?.kind === 'leave_order_as_is') {
    return leaveAsIs(work, pk)
  }
  const unsettled = current.certainty === 'unknown' && !chosen
  if (unsettled || otherUnknown(states, step.operationKey)) {
    return 'stop'
  }
  if (!chosen && current.dependencyUnconfirmed) {
    return 'continue'
  }
  const before = await settleByStatus(work, pk, 'before_write')
  if (before !== 'unmoved') {
    return before === 'settled' ? 'continue' : 'stop'
  }
  const { action } = ACTIONS[step.kind as keyof typeof ACTIONS]
  await performSupportedRequest(
    deps,
    context,
    step,
    'create',
    { kind: step.kind, linkedPk: pk, body: {} },
    () => transport.sendOrderAction(context.plan, action, pk, '{}'),
    recovery,
  )
  await settleByStatus(work, pk, 'after_write')
  return 'continue'
}

/**
 * Settles an issue or completion by the order's status. `unmoved` while the order still waits for
 * it. Any other status means someone moved the order, so the step ends as not done.
 */
async function settleByStatus(
  work: Work,
  pk: string,
  when: string,
): Promise<'settled' | 'unmoved' | 'unread'> {
  const { context, step } = work
  const { pool, runId, plan } = context
  await closeInterruptedWrites(context, step, pk)
  const { own, states } = await freshState(work)
  const sentIntent = own.createIntentId && ((await latestSend(context, step)) ?? own.createIntentId)
  const read = await orderRequests(work).order(pk, when, sentIntent ? 'verify' : 'read')
  const { from, to } = ACTIONS[step.kind as keyof typeof ACTIONS]
  if (read?.gone && own.certainty === 'unknown') {
    await recordConflict(work, read.intentId, 'own_record_missing')
  }
  if (!read?.value) {
    return read?.gone ? 'settled' : 'unread'
  }
  const { status, supplier } = read.value

  const assess = (outcome: 'matches' | 'missing_or_changed') =>
    recordSupportedAssessment(
      pool,
      runId,
      step.operationKey,
      read.intentId,
      sentIntent!,
      outcome,
      pk,
    )

  if (own.certainty === 'confirmed') {
    // An issued order goes on to be completed.
    await assess(status === to || status === 'complete' ? 'matches' : 'missing_or_changed')
    return 'settled'
  }
  // One already done was done to the right order, whatever its supplier is now.
  const sending = !sentIntent || (status === from && when === 'before_write')
  if (sending && supplier !== orderSupplierPk(plan, attributedCreatePks(states))) {
    await recordConflict(work, read.intentId, 'order_differs')
    return 'settled'
  }
  if (status === to) {
    await (sentIntent ? assess('matches') : recordFoundEffect(context, step, read.intentId, pk))
    return 'settled'
  }
  if (status === from) {
    if (sentIntent) {
      await assess('missing_or_changed')
    }
    return 'unmoved'
  }
  await recordConflict(work, read.intentId, 'order_status_changed')
  return 'settled'
}

/** The operator's end of an issue or completion that did nothing twice. */
async function leaveAsIs(work: Work, pk: string): Promise<Next> {
  const looked = await settleByStatus(work, pk, 'before_leaving')
  if (looked !== 'unmoved') {
    return looked === 'settled' ? 'continue' : 'stop'
  }
  const { own, states } = await freshState(work)
  if (orderRecovery(own, states) !== 'leave_order_as_is') {
    return 'stop'
  }
  await recordConflict(work, own.orderFacts!.unchangedBy!, 'order_left_as_is')
  return 'continue'
}
