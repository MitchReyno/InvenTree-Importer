/**
 * Drafts kept in component state that the navigation guard doesn't track, such as a session
 * message being typed. A restore's remount would drop them, so it waits for the operator.
 */
const holders = new Set<string>()

/** Records, from the input event, whether this draft holds text. */
export function markUnsavedDraft(id: string, present: boolean) {
  if (present) {
    holders.add(id)
  } else {
    holders.delete(id)
  }
}

export function hasUnsavedDrafts() {
  return holders.size > 0
}

/** The operator discarded every unsaved draft. */
export function clearUnsavedDrafts() {
  holders.clear()
}
