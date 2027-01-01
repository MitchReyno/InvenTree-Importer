import type { LotClaimPacing } from '#/processing/lot-claim.service.ts'

/**
 * Seals a group as soon as its lots allow, with no quiet period and a slot always to spare: for
 * tests that aren't about when the claim seals.
 */
export const UNPACED: LotClaimPacing = {
  quietMs: 0,
  maxWaitMs: 0,
  slotsToSpare: () => Promise.resolve(1),
}
