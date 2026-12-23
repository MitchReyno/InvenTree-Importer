/** Raw calls to the session tool server, and control over each photo release's outcome. */
import { randomUUID } from 'node:crypto'
import type { ServerResponse } from 'node:http'
import { subscribe, unsubscribe } from 'node:diagnostics_channel'
import type { SessionToolResultDto } from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { recordPhotoRelease } from '#/agents/tools/photo-release.service.ts'
import { appendSessionInbox } from '#/agents/tools/inbox.service.ts'
import { photoWithNote, type formedBatch, type Fixture } from './lot-pipeline.ts'

type Batch = Awaited<ReturnType<typeof formedBatch>>

export interface ToolCall {
  name: string
  args: Record<string, unknown>
}

/** A tool's result; its fields are read loosely, as the assertions name them. */
export type ToolReply = Partial<Extract<SessionToolResultDto, { ok: true }>> & {
  ok: boolean
  error?: string
}

/** Posts one call, or several as one batch, and returns each call's result in order. */
export async function post(
  url: string,
  token: string,
  calls: ToolCall[],
  signal?: AbortSignal,
): Promise<ToolReply[]> {
  const messages = calls.map((call, id) => ({
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name: call.name, arguments: call.args },
  }))
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify(messages.length === 1 ? messages[0] : messages),
    signal,
  })
  const body = (await response.json()) as object
  const replies = (Array.isArray(body) ? body : [body]) as {
    id: number
    result: { structuredContent: ToolReply }
  }[]
  return calls.map((_, id) => replies.find((reply) => reply.id === id)!.result.structuredContent)
}

/** What becomes of a release: a held one starts its transaction only at `letGo`. */
export type ReleaseFate = 'committed' | 'held' | 'failed' | 'acknowledgement_lost'

/** The production recorder with its outcomes steered, and each attempt listed by the view it names. */
export function steeredReleases() {
  const attempts: string[] = []
  const fates: ReleaseFate[] = []
  const held = new Set<() => void>()
  const record: typeof recordPhotoRelease = async (pool, attemptId, viewSeq) => {
    attempts.push(viewSeq)
    const fate = fates.shift() ?? 'committed'
    if (fate === 'held') {
      await new Promise<void>((resolve) => held.add(resolve))
    }
    if (fate === 'failed') {
      throw new Error('connection_lost')
    }
    await recordPhotoRelease(pool, attemptId, viewSeq)
    if (fate === 'acknowledgement_lost') {
      throw new Error('connection_lost')
    }
  }
  return {
    record,
    attempts,
    fates,
    held: () => held.size,
    letGo() {
      for (const resolve of held) {
        resolve()
      }
      held.clear()
    },
  }
}

/** Runs `act` on the server's response object for each request to `url` until stopped. */
export function onResponse(url: string, act: (response: ServerResponse) => void) {
  const port = new URL(url).port
  const listener = (message: unknown) => {
    const { response, server } = message as {
      response: ServerResponse
      server: { address(): { port: number } | null }
    }
    if (String(server.address()?.port) === port) {
      act(response)
    }
  }
  subscribe('http.server.request.start', listener)
  return () => {
    unsubscribe('http.server.request.start', listener)
  }
}

/** Drops the client's connection when the server writes the reply: after `sent` bytes of it. */
export function cutReply(response: ServerResponse, sent: 'none' | 'some') {
  const end = response.end.bind(response)
  response.end = ((...args: unknown[]) => {
    if (sent === 'some') {
      response.write('{')
    }
    response.socket?.destroy()
    return (end as (...values: unknown[]) => ServerResponse)(...args)
  }) as ServerResponse['end']
}

/** A photo only the named lot's session work may fetch, sent through its own evidence inbox. */
export async function privatePhoto(batch: Batch, jobId: string, label: string) {
  const { fixture, batchId, store } = batch
  const added = await photoWithNote(fixture, batchId, label, label, store)
  await transaction(fixture.writer.pool, (client) =>
    appendSessionInbox(client, {
      binding: fixture.config,
      lineageId: jobId,
      actorId: null,
      idempotencyKey: randomUUID(),
      kind: 'evidence',
      payload: { evidence_id: added.evidence, version_id: added.version },
    }),
  )
  return { evidence_id: added.evidence, version_id: added.version }
}

/** The versions with a persisted release on the attempt, read from the database. */
export async function releasedVersions(fixture: Fixture, attemptId: string) {
  const rows = await fixture.db.pool.query<{ version_id: string }>(
    `SELECT DISTINCT v.payload->>'version_id' AS version_id
     FROM agent_session_outbox r JOIN agent_session_outbox v
       ON v.session_id=r.session_id AND v.kind='photo_view' AND v.seq::text=r.payload->>'view_seq'
     WHERE r.session_id=$1 AND r.kind='photo_release'`,
    [attemptId],
  )
  return new Set(rows.rows.map((row) => row.version_id))
}
