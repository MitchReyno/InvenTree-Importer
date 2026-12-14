import type { SessionContinuationDto } from '@invimport/contracts'

/**
 * A lot group's session from a lot's view when Match holds every lot: no lot's send reaches it,
 * so nothing a lot sends continues it until Match clears one (`throughPeer` in `continuation.ts`).
 */
export const ALL_HELD: SessionContinuationDto = {
  action: 'none',
  needs: [],
  lot: { standing: 'held', via: null },
  waits_for: ['match'],
}
