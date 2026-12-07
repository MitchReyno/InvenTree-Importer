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

/**
 * Creates a handle for one mounted draft owner. Once retired on unmount, late async callbacks
 * from that mount can never re-register the draft after an operator discard.
 */
export function createDraftHandle(id: string) {
  let retired = false
  return {
    set(present: boolean) {
      if (!retired) {
        markUnsavedDraft(id, present)
      }
    },
    retire() {
      if (retired) {
        return
      }
      retired = true
      markUnsavedDraft(id, false)
    },
    isRetired() {
      return retired
    },
  }
}

export type DraftHandle = ReturnType<typeof createDraftHandle>

/** The operator discarded every unsaved draft. */
export function clearUnsavedDrafts() {
  if (holders.size === 0) {
    return
  }
  holders.clear()
  notify()
}
