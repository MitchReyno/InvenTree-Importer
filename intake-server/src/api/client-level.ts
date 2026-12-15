import type { IncomingHttpHeaders } from 'node:http'

import type { FastifyReply, FastifyRequest } from 'fastify'

import {
  CLIENT_LEVEL,
  CLIENT_LEVEL_HEADER,
  HISTORY_HEADER,
  UPDATE_REQUIRED_HEADER,
} from '@invimport/contracts'

/** The browser write contracts this server accepts. Older and newer levels are both refused. */
const SUPPORTED_CLIENT_LEVELS: ReadonlySet<string> = new Set([String(CLIENT_LEVEL)])

/** Operator chat, whose exact committed receipt is still replayed to a browser of any level. */
const RECEIPT_REPLAY_ROUTE = /^\/api\/v1\/batches\/[^/?]+\/processing\/[^/?]+\/inbox(?:\?|$)/

/** The audited POST that only reads, so a browser of any level may send it. */
const READ_ONLY_POST = /^\/api\/v1\/batches\/[^/?]+\/records\/existing\/lookup(?:\?|$)/

export const UPDATE_REQUIRED_MESSAGE = 'This page is out of date. Reload it before saving changes.'

/**
 * Whether a write names a write contract this server supports and, with a database, the history
 * it serves. Without a database nothing can be saved, so there is no history to name.
 */
export function writeCurrent(headers: IncomingHttpHeaders, historyId: string | undefined) {
  const level = headers[CLIENT_LEVEL_HEADER]
  return (
    typeof level === 'string' &&
    SUPPORTED_CLIENT_LEVELS.has(level) &&
    (historyId === undefined || headers[HISTORY_HEADER] === historyId)
  )
}

/**
 * Whether the request explicitly named a different database history than the server serves.
 * Only legacy requests with no history header may replay a committed chat receipt.
 */
export function hasMismatchedHistory(headers: IncomingHttpHeaders, historyId: string | undefined) {
  const named = headers[HISTORY_HEADER]
  return historyId !== undefined && named !== undefined && named !== historyId
}

/** Outdated writes let through to their route, which may only replay an exact receipt. */
const outdatedWrites = new WeakSet<FastifyRequest['raw']>()

/** Records that a write was let through from an outdated tab. */
export function markOutdatedWrite(request: FastifyRequest) {
  outdatedWrites.add(request.raw)
}

/** Whether this write came from a tab of another build or history. */
export function outdatedWrite(request: FastifyRequest) {
  return outdatedWrites.has(request.raw)
}

/** Whether a write from an unsupported client may still reach its route to replay a receipt. */
export function replaysReceipts(url: string) {
  return RECEIPT_REPLAY_ROUTE.test(url)
}

/** Whether a POST only reads, and so needs no supported level. */
export function readsOnly(url: string) {
  return READ_ONLY_POST.test(url)
}

/** Marks a refusal as update-required, so the browser latches writes off and keeps drafts. */
export function markUpdateRequired(reply: FastifyReply) {
  return reply.header(UPDATE_REQUIRED_HEADER, '1')
}

/** Refuses a write from an unsupported client before any route runs. */
export function refuseOutdatedClient(reply: FastifyReply, correlationId: string) {
  return markUpdateRequired(reply).code(409).send({
    code: 'update_required',
    message: UPDATE_REQUIRED_MESSAGE,
    recovery: 'refresh',
    correlation_id: correlationId,
  })
}
