import { clock } from '#/time/clock.ts'
import { notMadeFrom } from './create-answers.ts'
import type { SupportedState } from './effects-state.service.ts'
import { isKeyedCreate, isOrderAction } from './order-steps.ts'

/**
 * What recovering a line create, an issue, a completion or a receive depends on, derived from its
 * journal in insert order.
 */
export interface OrderFacts {
  /** The latest send that may have reached InvenTree, and when it was made. */
  sentAt: Date | null
  /** It was sent again. */
  resent: boolean
  /** Every send was answered 400. */
  refused: boolean
  /**
   * The latest check, when it was made after that send and showed it had done nothing: the order's
   * status as it was, or no item with the lot's key and nothing received on its line.
   */
  unchangedBy: string | null
}

export type OrderStepState = Pick<
  SupportedState,
  'operationKey' | 'kind' | 'certainty' | 'remotePks' | 'conflict' | 'orderFacts'
>

export type OrderRecovery =
  | 'resend_receive'
  | 'settle_not_received'
  | 'resend_order_action'
  | 'leave_order_as_is'
  | 'verify_effect'

/**
 * The one recovery an unknown receive, issue or completion offers: another look, one more send once
 * a look found it had done nothing, then its end. A receive is given time to finish before that.
 */
export function orderRecovery(
  state: OrderStepState,
  states: readonly OrderStepState[],
): OrderRecovery | null {
  const { kind, certainty, conflict, orderFacts: facts } = state
  const action = isOrderAction(kind)
  // A receive whose reply named its item is checked against that item, as any create is.
  const lostReceive = kind === 'create_stock' && state.remotePks.length === 0
  if (!facts || conflict || certainty !== 'unknown' || !(action || lostReceive)) {
    return null
  }
  // The journal admits one unknown per run, so this guards a state no run should reach.
  const otherUnknown = states.some(
    (item) => item.certainty === 'unknown' && item.operationKey !== state.operationKey,
  )
  if (!facts.unchangedBy || otherUnknown) {
    return 'verify_effect'
  }
  if (!facts.resent) {
    return action ? 'resend_order_action' : 'resend_receive'
  }
  if (action) {
    return 'leave_order_as_is'
  }
  const waited = facts.sentAt !== null && clock.wallNow() >= notMadeFrom({ sentAt: facts.sentAt })
  return waited ? 'settle_not_received' : 'verify_effect'
}

/**
 * Whether a check of an effect has something to read: the one record it made or changed, or what
 * carries the key of an order, line or receive whose reply was lost.
 */
export function isCheckable({
  remotePks,
  certainty,
  kind,
  orderFacts,
}: Pick<SupportedState, 'remotePks' | 'certainty' | 'kind' | 'orderFacts'>) {
  const byKey = isKeyedCreate(kind) || (kind === 'create_stock' && orderFacts !== null)
  return (
    certainty !== 'none' &&
    (remotePks.length === 1 || (certainty === 'unknown' && remotePks.length === 0 && byKey))
  )
}
