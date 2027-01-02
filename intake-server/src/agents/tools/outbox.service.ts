import { clock } from '#/time/clock.ts'
import type { Pool, PoolClient } from 'pg'
import { validate, type SessionOutboxItemDto } from '@invimport/contracts'
import type { Statements } from '#/db/statements.ts'
import { lockSession } from '#/agents/session/sessions.repository.ts'
import {
  insertOutboxEntry,
  selectLastOutboxSeq,
  selectLastStatusAt,
  selectLatestStatuses,
  selectStatusLines,
} from './outbox.repository.ts'

type OutboxEntry = Pick<SessionOutboxItemDto, 'kind' | 'payload'>

/** Locks the session row so sequences stay gap-free; the trigger refuses any other sequence. */
export async function appendSessionOutbox(
  client: PoolClient,
  sessionId: string,
  entry: OutboxEntry,
) {
  await lockSession(client, sessionId)
  const last = await selectLastOutboxSeq(client, sessionId)
  const seq = (last[0]?.seq ?? 0n) + 1n
  validate('SessionOutboxItem', {
    session_id: sessionId,
    seq: seq.toString(),
    created_at: clock.wallNow().toISOString(),
    ...entry,
  })
  await insertOutboxEntry(client, { sessionId, seq, kind: entry.kind, payload: entry.payload })
  return seq
}

/** When the session last published a status line, by database time. */
export async function lastStatusAt(client: PoolClient, sessionId: string) {
  const rows = await selectLastStatusAt(client, sessionId)
  return rows[0]?.createdAt
}

/** A session's newest status line, with its outbox sequence (comparable within its attempt). */
export interface LatestStatus {
  text: string
  at: string
  seq: string
}

/** Each session's newest status line, for lists and the header. */
export async function latestStatuses(client: PoolClient | Pool, sessionIds: readonly string[]) {
  if (!sessionIds.length) {
    return new Map<string, LatestStatus>()
  }
  const rows = await selectLatestStatuses(client, sessionIds)
  return new Map(
    rows.map((row): [string, LatestStatus] => [
      row.sessionId,
      {
        text: (row.payload as { text: string }).text,
        at: row.createdAt.toISOString(),
        seq: row.seq.toString(),
      },
    ]),
  )
}

/** Where a status line sits in its session's outbox. */
export interface StatusRef {
  sessionId: string
  seq: string
}

/** The status lines at these places; one that isn't there is left out. */
export async function statusLines(db: Statements, refs: readonly StatusRef[]) {
  const rows = await selectStatusLines(
    db,
    refs.map(({ sessionId }) => sessionId),
    refs.map(({ seq }) => seq),
  )

  return rows.rows.map((row): StatusRef & LatestStatus => ({
    sessionId: row.session_id,
    seq: row.seq,
    text: row.text,
    at: row.created_at.toISOString(),
  }))
}
