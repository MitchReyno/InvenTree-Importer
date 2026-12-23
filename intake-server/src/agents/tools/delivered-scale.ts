const SCALE_DECIMALS = 10_000

/**
 * Delivered pixels per source pixel, rounded for the agent to map positions back. Never zero,
 * which the contract refuses, however long the source.
 */
export function deliveredScale(deliveredLongEdge: number, sourceLongEdge: number): number {
  const rounded = Math.round((deliveredLongEdge / sourceLongEdge) * SCALE_DECIMALS)
  return Math.max(rounded, 1) / SCALE_DECIMALS
}
