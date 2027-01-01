import type { StockSnapshot } from '#/execution/authority.service.ts'
import type { ChoiceSelection } from '#/execution/effects/effects-recovery.service.ts'

/** What a queued dispatch asks for: only checks, only a link's or tags step's choice, or anything else. */
export type DispatchSelection = 'checks' | ChoiceSelection

/**
 * Whether a queued dispatch may still run, by its selection alone; `null` leaves it to the run's
 * journal (`journalOffers`). One that may not can never do anything, so the runner settles it.
 */
export function selectionOffered(selection: DispatchSelection) {
  if (selection === 'other') {
    return null
  }
  return selection !== 'withdrawn'
}

/** Nothing new may be sent while a result is unknown, and a complete run has nothing to send. */
export function journalOffers(journal: StockSnapshot['state']) {
  return journal !== 'recovery_required' && journal !== 'settled_complete'
}
