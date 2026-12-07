import { useSyncExternalStore } from 'react'

/**
 * Unsent messages to a session, kept outside the components so leaving the page keeps both the
 * text and its idempotency key: sending it again after an unconfirmed send cannot queue it twice.
 */
export type PendingMessage = { text: string; key: string | null }
export type HeldPendingMessage = { id: string; text: string }

const pending = new Map<string, PendingMessage>()
const listeners = new Set<() => void>()
const NONE: readonly HeldPendingMessage[] = []
let heldSnapshot: readonly HeldPendingMessage[] = NONE

function refreshHeldSnapshot() {
  const next: HeldPendingMessage[] = []
  for (const [id, entry] of pending.entries()) {
    if (entry.text.trim() !== '') {
      next.push({ id, text: entry.text })
    }
  }
  heldSnapshot = next.length ? next : NONE
  listeners.forEach((listener) => listener())
}

export function subscribePendingMessages(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function pendingMessage(storeKey: string): PendingMessage {
  return pending.get(storeKey) ?? { text: '', key: null }
}

/** Editing the text starts a new message, so it drops any earlier key. */
export function editPending(storeKey: string, text: string) {
  if (text) {
    pending.set(storeKey, { text, key: null })
  } else {
    pending.delete(storeKey)
  }
  refreshHeldSnapshot()
}

/** The key for sending the kept text, made once and reused until the send is confirmed. */
export function sendKey(storeKey: string, text: string) {
  const current = pending.get(storeKey)
  const key = current?.key ?? crypto.randomUUID()
  pending.set(storeKey, { text, key })
  refreshHeldSnapshot()
  return key
}

export function confirmPending(storeKey: string) {
  if (pending.delete(storeKey)) {
    refreshHeldSnapshot()
  }
}

/** Whether any non-blank message draft is still unsent. */
export function hasPendingMessages() {
  return heldSnapshot.length > 0
}

/** Reactive read of a kept draft by `storeKey`, surviving read-driven remounts. */
export function usePendingMessage(storeKey: string): string {
  return useSyncExternalStore(subscribePendingMessages, () => pending.get(storeKey)?.text ?? '')
}

/** Scope-owned unsent drafts kept readable even when their originating composer is unmounted. */
export function useHeldPendingMessages(): readonly HeldPendingMessage[] {
  return useSyncExternalStore(subscribePendingMessages, () => heldSnapshot)
}

/** Drops every unsent message whose key starts with `prefix`, when its drafts are discarded. */
export function clearPending(prefix: string) {
  let removed = false
  for (const key of [...pending.keys()]) {
    if (key.startsWith(prefix)) {
      pending.delete(key)
      removed = true
    }
  }
  if (removed) {
    refreshHeldSnapshot()
  }
}
