/**
 * The revision a saved command made: each moves its batch on by exactly one. A retry's answer can
 * be later, so taking the answer's revision for a waiting draft would let the draft overwrite a
 * change made in between.
 */
export function revisionAfter(expected: string) {
  return (BigInt(expected) + 1n).toString()
}
