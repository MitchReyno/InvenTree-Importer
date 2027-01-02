import { useSyncExternalStore } from 'react'
import type { QueryClient } from '@tanstack/react-query'
import { useServerScope } from '#/context'
import { serverQueryKey, type ServerScope } from '#/queries/scope'

/**
 * A chat message being sent, one whose send went unconfirmed, or one saved but not yet in a
 * history read. `after` is the newest inbox row the history showed when it was sent; a saved
 * send has its row's `seq` and `savedOrder`, its receipt's place in the history read order. Rows
 * are numbered per lot, so both count the rows of `jobId`, the lot it went through. A retry repeats
 * the send through that lot, whichever lot the session is open through. The store sets `sentAt` when
 * a send or its retry starts, and keeps it however the send ends.
 */
export type PendingSend = {
  text: string
  key: string
  jobId: string
  after: number
  sentAt?: string
  status: 'sending' | 'unconfirmed' | 'saved'
  seq?: number
  savedOrder?: number
}

/** A history read's place in the order it shares with send receipts. */
export type HistoryReadOrder = { readOrder?: number }

/**
 * Sends outlive the composer for as long as the page is open. Each session's sends are kept by
 * delivery key, in the order sent, from before the request starts; an unconfirmed one until the
 * operator retries or discards it, and a saved one until every held history read covers it.
 */
const pendingSends = new Map<string, readonly PendingSend[]>()
/** Each store key's batch and session, so a held send can find the reads that cover it. */
const sessions = new Map<string, { batchId: string; attemptId: string }>()
/**
 * The newest row each lot's sends were saved as, kept after those sends retire. Rows are numbered
 * per lot, so the floor is the lot's, across its sessions.
 */
const floors = new Map<string, number>()
let order = 0
const listeners = new Set<() => void>()
const NONE: readonly PendingSend[] = []

let heldSnapshot: readonly PendingSend[] = NONE
/** What `unsettledSends` worked out for each view, until the sends change. */
const unsettledByView = new Map<string, readonly UnsettledSend[]>()

function refreshHeldSnapshot() {
  unsettledByView.clear()
  const next: PendingSend[] = []
  for (const sends of pendingSends.values()) {
    for (const send of sends) {
      if (send.status !== 'saved') {
        next.push(send)
      }
    }
  }
  heldSnapshot = next.length ? next : NONE
}

export function subscribePendingSends(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function publish(storeKey: string, sends: readonly PendingSend[]) {
  if (sends.length) {
    pendingSends.set(storeKey, sends)
  } else {
    pendingSends.delete(storeKey)
    sessions.delete(storeKey)
  }
  for (const { jobId, seq } of sends) {
    if (seq !== undefined) {
      const lot = lotKey(storeKey, jobId)
      floors.set(lot, Math.max(floors.get(lot) ?? 0, seq))
    }
  }
  refreshHeldSnapshot()
  listeners.forEach((listener) => listener())
}

/**
 * The next place in one order shared by history reads, taken as each read starts, and send
 * receipts, taken as each arrives. A read placed after a receipt started after the row was saved,
 * so it holds the row or a newest page that has moved past it.
 */
export function nextHistoryOrder() {
  order += 1
  return order
}

function scopeKey(scope: ServerScope) {
  return [scope.origin, scope.actorId, scope.targetId, scope.targetContextId].join('|')
}

/**
 * One session's sends, through any of its lots, within one server scope, so another origin or
 * account never sees them, and another session of a lot never shows or retries them.
 */
export function pendingSendKey(scope: ServerScope, batchId: string, attemptId: string) {
  return [scopeKey(scope), batchId, attemptId].join('|')
}

/** Another session's store key, in the same scope and batch. */
export function siblingSendKey(storeKey: string, attemptId: string) {
  return `${storeKey.slice(0, storeKey.lastIndexOf('|'))}|${attemptId}`
}

/** What every session's chat draft for one lot is kept under. */
export function lotDraftPrefix(storeKey: string, jobId: string) {
  return `draft:${lotKey(storeKey, jobId)}|`
}

/** A lot's chat draft for one session, which alone it is ever sent to. */
export function chatDraftKey(storeKey: string, jobId: string) {
  return `${lotDraftPrefix(storeKey, jobId)}${storeKey.slice(storeKey.lastIndexOf('|') + 1)}`
}

/** Where a lot's box keeps that Retry found a message queued, until the operator has seen it. */
export function recoveredKey(storeKey: string, jobId: string) {
  return `recovered:${lotKey(storeKey, jobId)}`
}

/** Stands for the session before one is chosen; nothing can be sent under it. */
export const UNPINNED_SESSION = 'unpinned'

/** A lot's inbox, whichever session its sends name. */
function lotKey(storeKey: string, jobId: string) {
  return `${storeKey.slice(0, storeKey.lastIndexOf('|'))}|${jobId}`
}

/** Discards a server scope's sends when that scope ends, as its private cache is. */
export function dropScopeSends(scope: ServerScope) {
  const prefix = `${scopeKey(scope)}|`
  const ended = [...pendingSends.keys()].filter((key) => key.startsWith(prefix))
  const floorsEnded = [...floors.keys()].filter((key) => key.startsWith(prefix))
  floorsEnded.forEach((key) => floors.delete(key))
  ended.forEach((key) => {
    pendingSends.delete(key)
    sessions.delete(key)
  })
  if (ended.length) {
    refreshHeldSnapshot()
    listeners.forEach((listener) => listener())
  }
}

/** The current scope's key for a session's sends. */
export function usePendingSendKey(batchId: string, attemptId: string) {
  return pendingSendKey(useServerScope(), batchId, attemptId)
}

/** The session a store key names, as `pendingSendKey` built it. */
export type PendingSendSession = {
  storeKey: string
  batchId: string
  attemptId: string
}

/**
 * Starts a send, or a retry of one, with this delivery key. A new send's row is newer than every
 * row its lot's earlier sends were saved as, so its text match starts above them too, even
 * once those sends have been retired.
 */
export function startPendingSend(session: PendingSendSession, send: PendingSend) {
  const sends = pendingSends.get(session.storeKey) ?? NONE
  const known = sends.find((candidate) => candidate.key === send.key)
  const after = known
    ? known.after
    : Math.max(send.after, floors.get(lotKey(session.storeKey, send.jobId)) ?? 0)
  sessions.set(session.storeKey, { batchId: session.batchId, attemptId: session.attemptId })
  const started = { ...send, after, sentAt: new Date().toISOString() }
  publish(
    session.storeKey,
    known
      ? sends.map((candidate) => (candidate.key === send.key ? started : candidate))
      : [...sends, started],
  )
}

/**
 * Records how a send ended, only while the send is still held: one whose scope ended, or that was
 * discarded, while its request ran stays gone.
 */
export function settlePendingSend(storeKey: string, send: PendingSend) {
  const sends = pendingSends.get(storeKey) ?? NONE
  const held = sends.find((candidate) => candidate.key === send.key)
  if (!held) {
    return
  }
  // The floor set when the send started stays, so a retry still matches only newer rows.
  const settled = { ...send, after: held.after, sentAt: held.sentAt }
  publish(
    storeKey,
    sends.map((candidate) => (candidate.key === send.key ? settled : candidate)),
  )
}

/** Drops the send with this delivery key, as Discard does. */
export function dropPendingSend(storeKey: string, key: string) {
  const sends = pendingSends.get(storeKey) ?? NONE
  publish(
    storeKey,
    sends.filter((candidate) => candidate.key !== key),
  )
}

/** Whether the send with this delivery key is still held (neither discarded nor cleared). */
export function hasPendingSendKey(storeKey: string, key: string) {
  return (pendingSends.get(storeKey) ?? NONE).some((candidate) => candidate.key === key)
}

/** Whether any session still has a chat send in flight or unconfirmed. */
export function hasAnyPendingSend() {
  for (const sends of pendingSends.values()) {
    if (sends.some((send) => send.status !== 'saved')) {
      return true
    }
  }

  return false
}

/** Discards every held send and floor across sessions when the operator abandons unsaved work. */
export function clearPendingSends() {
  const hadAny = pendingSends.size > 0 || sessions.size > 0 || floors.size > 0
  pendingSends.clear()
  sessions.clear()
  floors.clear()
  if (hadAny) {
    refreshHeldSnapshot()
    listeners.forEach((listener) => listener())
  }
}

/** In-flight or unconfirmed chat sends across sessions, kept readable independent of transcript cache. */
export function useHeldPendingSends(): readonly PendingSend[] {
  return useSyncExternalStore(subscribePendingSends, () => heldSnapshot)
}

/** A send that isn't settled, with the session it names. */
export type UnsettledSend = PendingSend & { session: PendingSendSession }

const NO_UNSETTLED: readonly UnsettledSend[] = []

/**
 * The sends in flight or unconfirmed that a lot's message box answers for: the shown session's,
 * through any of its lots, and the lot's own to any of its sessions, so a newer session never hides
 * one sent to an earlier.
 */
export function unsettledSends(storeKey: string, jobId: string): readonly UnsettledSend[] {
  const view = `${storeKey}|${jobId}`
  const held = unsettledByView.get(view)
  if (held) {
    return held
  }
  const lot = lotKey(storeKey, jobId)
  const sends = [...pendingSends].flatMap(([key, kept]) =>
    kept
      .filter((send) => send.status !== 'saved')
      .filter((send) => key === storeKey || lotKey(key, send.jobId) === lot)
      .map((send) => ({ ...send, session: { storeKey: key, ...sessions.get(key)! } })),
  )
  const next = sends.length ? sends : NO_UNSETTLED
  unsettledByView.set(view, next)
  return next
}

export function useUnsettledSends(storeKey: string, jobId: string) {
  return useSyncExternalStore(subscribePendingSends, () => unsettledSends(storeKey, jobId))
}

/** The session's sends, oldest first. */
export function usePendingSends(storeKey: string) {
  return useSyncExternalStore(subscribePendingSends, () => pendingSends.get(storeKey) ?? NONE)
}

type HistoryRow = { id: string; who: string; details: { kind: string; text?: string } }

type HeldRead = HistoryReadOrder & {
  /** The lot the history was read through, and its current session. */
  session: { job_id: string; current_attempt_id: string }
  entries: readonly HistoryRow[]
}

/**
 * An inbox row's lot and sequence. The read's own lot's rows are `inbox:<seq>`; another lot's, in a
 * session they share, are `inbox:<job>:<seq>`.
 */
const INBOX_ROW = /^inbox:(?:([^:]+):)?(\d+)$/

/** The other lot an inbox row belongs to; undefined for the read's own lot. */
export function inboxRowJob(id: string) {
  return INBOX_ROW.exec(id)?.[1]
}

/** The sequence of a lot's inbox row in a read; 0 for any other row. */
export function inboxSeq(id: string, jobId: string, read: Pick<HeldRead, 'session'>) {
  const match = INBOX_ROW.exec(id)
  const row = match?.[1] ?? read.session.job_id

  return match && row === jobId ? Number(match[2]) : 0
}

/** The newest inbox row of a lot that a history shows, which a send records as its starting point. */
export function newestInboxSeq(read: Pick<HeldRead, 'session' | 'entries'>, jobId: string) {
  return read.entries.reduce(
    (newest, entry) => Math.max(newest, inboxSeq(entry.id, jobId, read)),
    0,
  )
}

/**
 * Whether a read already accounts for a saved send: it holds the send's row or a newer inbox row,
 * or it started after the receipt, so a row that has left its newest page is older than the page.
 */
function readCovers(read: HeldRead, send: PendingSend) {
  const started = read.readOrder
  const startedAfterReceipt =
    started !== undefined && send.savedOrder !== undefined && started > send.savedOrder
  if (startedAfterReceipt) {
    return true
  }

  return send.seq !== undefined && newestInboxSeq(read, send.jobId) >= send.seq
}

/**
 * The messages to show at the end of a history, "Sending…" or "Sent", that the read doesn't hold
 * yet. A saved send shows until the read covers it (`readCovers`), so a row that later leaves the
 * newest page never returns. Before its receipt, a send is matched to a newer chat row with its
 * text, each row to one send in the order sent.
 */
export function unreadPendingSends(sends: readonly PendingSend[], read: HeldRead) {
  const { entries } = read

  const rowOf = (jobId: string, seq: number) => `${jobId}:${seq}`

  const claimed = new Set(
    sends.flatMap((send) => (send.seq === undefined ? [] : [rowOf(send.jobId, send.seq)])),
  )
  const shown: PendingSend[] = []
  for (const send of sends) {
    if (send.status === 'unconfirmed') {
      continue
    }
    if (send.status === 'saved') {
      if (!readCovers(read, send)) {
        shown.push(send)
      }
      continue
    }
    const row = entries.find((entry) => {
      const seq = inboxSeq(entry.id, send.jobId, read)
      return (
        seq > send.after &&
        !claimed.has(rowOf(send.jobId, seq)) &&
        entry.who === 'operator' &&
        entry.details.kind === 'chat' &&
        entry.details.text === send.text
      )
    })
    if (row) {
      claimed.add(rowOf(send.jobId, inboxSeq(row.id, send.jobId, read)))
    } else {
      shown.push(send)
    }
  }

  return shown
}

/**
 * The history reads whose surface, the drawer or the session page, shows the session's sends, or
 * null while one is being read: a request in flight may have started before a receipt, so its
 * result is unknown until it lands. A session is read through any of its lots.
 */
function settledReads(
  client: QueryClient,
  scope: ServerScope,
  { batchId, attemptId }: { batchId: string; attemptId: string },
) {
  const reads: HeldRead[] = []
  const prefix = serverQueryKey(scope, 'processing', batchId, 'history')
  for (const query of client.getQueryCache().findAll({ queryKey: prefix })) {
    // `useSessionHistory`'s keys: the lot, `newest`, `page` or `range`, then the session or `all`.
    const [view, shown] = query.queryKey.slice(prefix.length + 1)
    // The range is older than the page read beside it, which is what shows the newest rows.
    if (view === 'range') {
      continue
    }
    const pinned = shown !== undefined && shown !== 'all'
    if (pinned && shown !== attemptId) {
      continue
    }
    if (query.state.fetchStatus === 'fetching') {
      return null
    }
    const read = query.state.data as HeldRead | undefined
    // A read of a lot's every session shows the sends of the one it reads as current.
    if (read && (pinned || read.session.current_attempt_id === attemptId)) {
      reads.push(read)
    }
  }

  return reads
}

/**
 * Drops this scope's saved sends that every held history read covers, once none is being read. A
 * read not in the cache has no older copy to show: the surface that mounts it reads afresh.
 */
export function retireCoveredSends(client: QueryClient, scope: ServerScope) {
  const prefix = `${scopeKey(scope)}|`
  for (const [storeKey, sends] of [...pendingSends]) {
    const session = sessions.get(storeKey)
    if (!storeKey.startsWith(prefix) || !session) {
      continue
    }
    const reads = settledReads(client, scope, session)
    if (!reads) {
      continue
    }
    const kept = sends.filter(
      (send) => send.status !== 'saved' || !reads.every((read) => readCovers(read, send)),
    )
    if (kept.length !== sends.length) {
      publish(storeKey, kept)
    }
  }
}
