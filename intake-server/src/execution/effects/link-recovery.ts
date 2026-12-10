import type { SupportedState } from './effects-state.ts'

/** What a `/4` link's recovery depends on, derived from its journal in insert order (design D4). */
export interface LinkFacts {
  /** The one resend's link may have reached InvenTree: it was not proven unsent. */
  resent: boolean
  /** The `sequence` of the latest link intent that may have reached InvenTree. */
  latestLink: number | null
  /** The `sequence` of an item read after that link which found another barcode on the item. */
  labelSeen: number | null
  /** The latest read-back receipt and its verify intent. */
  receipt: {
    sequence: number
    intentId: string
    outcome: 'matches' | 'missing_or_changed' | 'unavailable'
  } | null
}

export type LinkState = Pick<
  SupportedState,
  'operationKey' | 'kind' | 'certainty' | 'remotePks' | 'conflict' | 'linkFacts'
>

export type LinkRecovery = 'resend_link' | 'settle_without_link' | 'verify_effect'

/**
 * The one recovery an unknown `/4` link offers (design D4, "Link recovery"). Each sends something
 * new or settles the link, so a link never waits on a check that can't change anything. Review's
 * offer, recovery selection, the journal's resend check and apply's settle all ask this.
 */
export function linkRecovery(state: LinkState, states: readonly LinkState[]): LinkRecovery | null {
  const facts = state.linkFacts
  const recoverable =
    state.kind === 'link_stock_barcode' &&
    facts !== null &&
    !state.conflict &&
    state.certainty === 'unknown' &&
    state.remotePks.length === 1
  if (!recoverable || !facts) {
    return null
  }

  const noOwnerAfter = (sequence: number) =>
    facts.receipt?.outcome === 'missing_or_changed' && facts.receipt.sequence > sequence

  // A barcode on the item stops any resend, so only a newer read-back can settle the link.
  if (facts.labelSeen !== null) {
    return noOwnerAfter(facts.labelSeen) ? 'settle_without_link' : 'verify_effect'
  }
  if (!noOwnerAfter(facts.latestLink ?? 0)) {
    return 'verify_effect'
  }
  if (facts.resent) {
    return 'settle_without_link'
  }
  const otherUnknown = states.some(
    (item) => item.certainty === 'unknown' && item.operationKey !== state.operationKey,
  )
  return otherUnknown ? 'verify_effect' : 'resend_link'
}
