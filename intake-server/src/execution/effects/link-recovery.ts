import type { SupportedState } from './effects-state.service.ts'
import { dependencyMet } from './state-rules.ts'

/** What a `/4` link's recovery depends on, derived from its journal in insert order (design D4). */
export interface LinkFacts {
  /** The one resend's link may have reached InvenTree: it was not proven unsent. */
  resent: boolean
  /** The `sequence` of the latest link intent that may have reached InvenTree. */
  latestLink: number | null
  /**
   * The `sequence` of the latest item read after that link that stopped a resend: it showed
   * another barcode, or answered nothing provable (the item gone, or an unreadable reply).
   */
  resendBlocked: number | null
  /** The link's stock line, whose attribution gates a resend here and in apply. */
  stockKey: string
  /** The latest read-back receipt and its verify intent. */
  receipt: {
    sequence: number
    intentId: string
    outcome: 'matches' | 'missing_or_changed' | 'unavailable'
  } | null
}

export type LinkState = Pick<
  SupportedState,
  | 'operationKey'
  | 'kind'
  | 'certainty'
  | 'remotePks'
  | 'conflict'
  | 'linkFacts'
  | 'verification'
  | 'recordDeleted'
>

export type LinkRecovery = 'resend_link' | 'settle_without_link' | 'verify_effect'

/**
 * What a dispatch's selections are to its run's links: only resends and settles, every one still
 * `offered` or some `withdrawn`, or anything `other`.
 */
export type LinkSelection = 'offered' | 'withdrawn' | 'other'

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

  // An item read that stopped a resend needs a newer read-back before the link can settle.
  if (facts.resendBlocked !== null) {
    return noOwnerAfter(facts.resendBlocked) ? 'settle_without_link' : 'verify_effect'
  }
  if (!noOwnerAfter(facts.latestLink ?? 0)) {
    return 'verify_effect'
  }
  const stock = states.find((item) => item.operationKey === facts.stockKey)
  // The journal admits one unknown per run, so this guards a state no run should reach.
  const otherUnknown = states.some(
    (item) => item.certainty === 'unknown' && item.operationKey !== state.operationKey,
  )
  // Apply resends only what this offers: one unused resend on a line its link may be sent on
  // (`dependencyMet`, attribution alone); the resend's item read decides the rest.
  const resendable = !facts.resent && dependencyMet(state.kind, stock) && !otherUnknown
  return resendable ? 'resend_link' : 'settle_without_link'
}

/** Judges a dispatch's selections by the rule that offered them, on the run's current states. */
export function linkSelection(
  selected: readonly { operationKey: string; kind: string }[],
  states: readonly LinkState[],
): LinkSelection {
  const onlyLinks =
    selected.length > 0 &&
    selected.every(({ kind }) => kind === 'resend_link' || kind === 'settle_without_link')
  if (!onlyLinks) {
    return 'other'
  }
  const offered = selected.every(({ operationKey, kind }) => {
    const state = states.find((item) => item.operationKey === operationKey)
    return state !== undefined && linkRecovery(state, states) === kind
  })
  return offered ? 'offered' : 'withdrawn'
}
