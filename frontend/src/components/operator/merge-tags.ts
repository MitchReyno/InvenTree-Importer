import { tagKey } from '@invimport/contracts'

/** Adds each tag InvenTree would not take as one already there. */
export function mergeTags(existing: readonly string[], added: readonly string[]) {
  const merged = [...existing]
  for (const tag of added) {
    if (!merged.some((value) => tagKey(value) === tagKey(tag))) {
      merged.push(tag)
    }
  }
  return merged
}
