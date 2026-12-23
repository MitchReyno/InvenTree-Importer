import type { StockSnapshot } from '#/execution/authority.service.ts'
import type { LinkSelection } from '#/execution/effects/link-recovery.ts'

/** What a queued dispatch asks for: a start selects nothing, so it is neither. */
export interface DispatchSelection {
  /** Every selection only checks what the run already sent. */
  verificationOnly: boolean
  links: LinkSelection
}

/**
 * Whether the run, as its journal now stands, still offers what a queued dispatch asks for. One it
 * no longer offers can never do anything, so the runner settles it rather than leaving it queued.
 */
export function stillOffered(selection: DispatchSelection, journal: StockSnapshot['state']) {
  if (selection.verificationOnly) {
    return true
  }
  // A link recovery is for a link whose result is unknown, so its run always needs checking.
  if (selection.links !== 'other') {
    return selection.links === 'offered'
  }
  // Nothing else may be sent while a result is unknown, and a complete run has nothing to send.
  return journal !== 'recovery_required' && journal !== 'settled_complete'
}
