import { useSyncExternalStore } from 'react'
import type { AgentRequest } from './agent-requests'

/** A request in flight, or one whose send went unconfirmed and may be queued. */
export type HeldRequest = AgentRequest & { state: 'sending' | 'unconfirmed' }

/**
 * Unsent messages to a session, kept outside the components so leaving the page keeps both the
 * text and the request it was sent as: sending that again cannot queue it twice.
 */
export type PendingMessage = { text: string; request: HeldRequest | null }
export type HeldPendingMessage = { id: string; text: string }

const NOTHING: PendingMessage = { text: '', request: null }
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
  return pending.get(storeKey) ?? NOTHING
}

/** Editing the text starts a new message, so it drops any earlier request. */
export function editPending(storeKey: string, text: string) {
  if (text) {
    pending.set(storeKey, { text, request: null })
  } else {
    pending.delete(storeKey)
  }
  refreshHeldSnapshot()
}

/** Keeps what was sent, from before its request starts until it is confirmed or let go. */
export function holdRequest(storeKey: string, request: AgentRequest, state: HeldRequest['state']) {
  const { jobId, attemptId, text, key, source } = request
  pending.set(storeKey, {
    text,
    request: { jobId, attemptId, text, key, ...(source ? { source } : {}), state },
  })
  refreshHeldSnapshot()
}

/** Keeps the text of a request that queued nothing, as an unsent message again. */
export function releaseRequest(storeKey: string) {
  const current = pending.get(storeKey)
  if (current?.request) {
    editPending(storeKey, current.text)
  }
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

/** The kept message's request, in flight or unconfirmed. */
export function usePendingRequest(storeKey: string): HeldRequest | null {
  return useSyncExternalStore(
    subscribePendingMessages,
    () => pending.get(storeKey)?.request ?? null,
  )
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
