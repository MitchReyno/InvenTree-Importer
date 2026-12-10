import type { SupportedState } from './effects-state.ts'

/** What a `/4` link's resend depends on, derived from its journal (design D4). */
export interface LinkResendFacts {
  /** A link was already authorised under a `resend_link` recovery: the one resend is used. */
  resent: boolean
  /** The latest read-back came after every request an earlier resend attempt made. */
  receiptCurrent: boolean
}

export type ResendState = Pick<
  SupportedState,
  'operationKey' | 'kind' | 'certainty' | 'verification' | 'conflict' | 'linkResend'
>

/**
 * The resend's own write check, which the journal repeats just before authorising the link: an
 * unknown link whose read-back proved its key unowned, never resent, with nothing else unknown.
 */
export function linkResendAuthorised(state: ResendState, states: readonly ResendState[]) {
  const proved = state.certainty === 'unknown' && state.verification === 'missing_or_changed'
  const otherUnknown = states.some(
    (item) => item.certainty === 'unknown' && item.operationKey !== state.operationKey,
  )
  return (
    state.kind === 'link_stock_barcode' &&
    !state.conflict &&
    proved &&
    state.linkResend?.resent === false &&
    !otherUnknown
  )
}

/**
 * Whether Review offers, and recovery may select, the resend: the write check, and a read-back
 * newer than any earlier resend attempt, so a stale "no owner" can't offer it again.
 */
export function linkResendOffered(state: ResendState, states: readonly ResendState[]) {
  return linkResendAuthorised(state, states) && state.linkResend?.receiptCurrent === true
}
