import { useEffect, useSyncExternalStore } from 'react'
import type { AgentRequest } from './agent-requests'

/** A request in flight, or one whose send went unconfirmed and may be queued. */
export type HeldRequest = AgentRequest & { state: 'sending' | 'unconfirmed' }

/**
 * Unsent messages to a session, kept outside the components so leaving the page keeps both the
 * text and the request it was sent as: sending that again cannot queue it twice.
 */
export type PendingMessage = {
  text: string
  request: HeldRequest | null
  /** Why its last attempt failed. Kept here, since its form can go before the answer comes. */
  problem?: string
  /** The text of a message that arrived, until a form has said so. */
  queued?: string
}
/** A kept message; `sent` once it went out as a request, so it may be queued. */
export type HeldPendingMessage = { id: string; text: string; sent: boolean }

const NOTHING: PendingMessage = { text: '', request: null }
const pending = new Map<string, PendingMessage>()
const listeners = new Set<() => void>()
const NONE: readonly HeldPendingMessage[] = []
let heldSnapshot: readonly HeldPendingMessage[] = NONE
/** Counts every change, for a reader of more than the held messages. */
let version = 0

function refreshHeldSnapshot() {
  version += 1
  const next: HeldPendingMessage[] = []
  for (const [id, entry] of pending.entries()) {
    if (entry.text.trim() !== '') {
      next.push({ id, text: entry.text, sent: entry.request !== null })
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

/**
 * Editing the text starts a new message, so it drops any earlier request and its problem, unless
 * `problem` says what still stands in the way.
 */
export function editPending(storeKey: string, text: string, problem?: string) {
  if (text) {
    pending.set(storeKey, {
      text,
      request: null,
      ...(problem ? { problem } : {}),
    })
  } else {
    pending.delete(storeKey)
  }
  refreshHeldSnapshot()
}

/** Puts text ahead of a kept draft, so neither is lost. */
export function prependPending(storeKey: string, text: string, problem?: string) {
  const typed = pendingMessage(storeKey).text
  editPending(storeKey, typed.trim() === '' ? text : `${text}\n\n${typed}`, problem)
}

/** Keeps what was sent, from before its request starts until it is confirmed or let go. */
export function holdRequest(
  storeKey: string,
  request: AgentRequest,
  state: HeldRequest['state'],
  problem?: string,
) {
  const { jobId, attemptId, text, key, source } = request
  pending.set(storeKey, {
    text,
    request: { jobId, attemptId, text, key, ...(source ? { source } : {}), state },
    ...(problem ? { problem } : {}),
  })
  refreshHeldSnapshot()
}

/** Keeps the text of a request that queued nothing, as an unsent message again. */
export function releaseRequest(storeKey: string, problem?: string) {
  const current = pending.get(storeKey)
  if (current?.request) {
    editPending(storeKey, current.text, problem)
  }
}

/** Keeps that this message arrived, where no kept request held it. */
export function noteQueued(storeKey: string, text: string) {
  pending.set(storeKey, { text: '', request: null, queued: text })
  refreshHeldSnapshot()
}

/** Keeps only that a message arrived, until whichever form is on screen has said so. */
export function confirmQueued(storeKey: string) {
  const current = pending.get(storeKey)
  if (current) {
    pending.set(storeKey, { text: '', request: null, queued: current.text })
    refreshHeldSnapshot()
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

/** The text of a message that arrived and hasn't been told yet, or empty. */
export function usePendingQueued(storeKey: string): string {
  return useSyncExternalStore(subscribePendingMessages, () => pending.get(storeKey)?.queued ?? '')
}

/** Why the kept message's last attempt failed, or empty. */
export function usePendingProblem(storeKey: string): string {
  return useSyncExternalStore(subscribePendingMessages, () => pending.get(storeKey)?.problem ?? '')
}

/** The kept messages a mounted control shows, with how many show each. */
const shown = new Map<string, number>()

function changeShown(storeKey: string, by: 1 | -1) {
  const count = (shown.get(storeKey) ?? 0) + by
  if (count > 0) {
    shown.set(storeKey, count)
  } else {
    shown.delete(storeKey)
  }
  refreshHeldSnapshot()
}

/** Says this control shows the kept message, so `useHiddenRequests` leaves it out. */
export function useShowsRequest(storeKey: string) {
  useEffect(() => {
    changeShown(storeKey, 1)
    return () => changeShown(storeKey, -1)
  }, [storeKey])
}

/** The unsent drafts under `prefix`, with why the last attempt at each failed. */
export function useDraftsUnder(prefix: string) {
  useSyncExternalStore(subscribePendingMessages, () => version)

  return [...pending].flatMap(([id, { text, request, problem }]) =>
    id.startsWith(prefix) && !request && text.trim() !== '' ? [{ id, text, problem }] : [],
  )
}

/** The messages under `prefix` whose outcome no mounted control shows, by store key. */
export function useHiddenRequests(prefix: string): string[] {
  useSyncExternalStore(subscribePendingMessages, () => version)

  return [...pending.keys()].filter((id) => {
    const entry = pending.get(id)

    return (
      id.startsWith(prefix) &&
      !shown.has(id) &&
      Boolean(entry?.request || entry?.problem || entry?.queued)
    )
  })
}

/** Scope-owned unsent drafts kept readable even when their originating composer is unmounted. */
export function useHeldPendingMessages(): readonly HeldPendingMessage[] {
  return useSyncExternalStore(subscribePendingMessages, () => heldSnapshot)
}

/** Drops the unsent drafts under `prefix`. What was sent may be queued, so it is kept. */
export function clearDrafts(prefix: string) {
  for (const [key, { request, queued }] of [...pending]) {
    if (key.startsWith(prefix) && !request && !queued) {
      confirmPending(key)
    }
  }
}

/** Drops every message, sent ones too, whose key starts with `prefix`, when its drafts are discarded. */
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
