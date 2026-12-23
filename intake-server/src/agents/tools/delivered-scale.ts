const SCALE_DECIMALS = 10_000

/**
 * Delivered pixels per source pixel, for the agent to map positions back. Rounded, unless the
 * source is so long that rounding would give zero, which the contract refuses.
 */
export function deliveredScale(deliveredLongEdge: number, sourceLongEdge: number): number {
  const ratio = deliveredLongEdge / sourceLongEdge
  return Math.round(ratio * SCALE_DECIMALS) / SCALE_DECIMALS || ratio
}
