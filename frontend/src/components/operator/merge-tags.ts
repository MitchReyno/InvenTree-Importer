import { tagKey } from '@invimport/contracts'

/** Uses the inventory adapter's duplicate policy, so only all-ASCII names fold case. */
export function mergeTags(existing: readonly string[], added: readonly string[]) {
  const merged = [...existing]
  for (const tag of added) {
    if (!merged.some((value) => tagKey(value) === tagKey(tag))) {
      merged.push(tag)
    }
  }
  return merged
}
