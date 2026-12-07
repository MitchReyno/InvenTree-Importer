/**
 * Drafts kept in component state that the navigation guard doesn't track, such as a session
 * message being typed. A restore's remount would drop them, so it waits for the operator.
 */
const holders = new Set<string>()
const listeners = new Set<() => void>()

function notify() {
  for (const listener of listeners) {
    listener()
  }
}

export function subscribeUnsavedDrafts(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Records, from the input event, whether this draft holds text. */
export function markUnsavedDraft(id: string, present: boolean) {
  const had = holders.has(id)
  if (present) {
    holders.add(id)
  } else {
    holders.delete(id)
  }
  if (had !== present) {
    notify()
  }
}

export function hasUnsavedDrafts() {
  return holders.size > 0
}

/** The operator discarded every unsaved draft. */
export function clearUnsavedDrafts() {
  if (holders.size === 0) {
    return
  }
  holders.clear()
  notify()
}
