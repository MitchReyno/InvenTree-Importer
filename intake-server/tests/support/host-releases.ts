/** Raw calls to the session tool server, and control over each photo release's outcome. */
import type { ServerResponse } from 'node:http'
import { subscribe, unsubscribe } from 'node:diagnostics_channel'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import type { CaptureSnapshotDto, SessionToolResultDto } from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { recordPhotoRelease } from '#/agents/tools/photo-release.service.ts'
import { interruptRunningSessions } from '#/agents/session/session-runner.service.ts'
import type { BlobStore } from '#/media/blobs/blob-store.service.ts'
import type { Fixture } from './lot-pipeline.ts'
import { linkToLot, patternedPage } from './question-figures.ts'
import { seedPhoto } from './sessions.ts'
import { running } from './stage-sessions.ts'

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
  const writing = new Set<Promise<void>>()
  const record: typeof recordPhotoRelease = async (pool, attemptId, viewSeq) => {
    attempts.push(viewSeq)
    const fate = fates.shift() ?? 'committed'
    if (fate === 'held') {
      await new Promise<void>((resolve) => held.add(resolve))
    }
    if (fate === 'failed') {
      throw new Error('connection_lost')
    }
    const write = recordPhotoRelease(pool, attemptId, viewSeq)
    writing.add(write)
    try {
      await write
    } finally {
      writing.delete(write)
    }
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
    /** The process died: a release that had not reached the database never will. */
    lose() {
      held.clear()
    },
    /** Before the fixture goes: abandons held releases and joins those being written. */
    async stop() {
      held.clear()
      await Promise.allSettled(writing)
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

/** The batch's lot with this label. */
export async function labelledLot(fixture: Fixture, batchId: string, label: string) {
  const batch = (await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto
  return batch.lots.find((lot) => lot.label === label)!
}

/**
 * A photo linked to one lot before its sessions are queued, so their sealed media scope holds it
 * and the other lots' does not (`src/media/inputs.service.ts`). For `beforeMatch`.
 */
export async function lotPhoto(
  fixture: Fixture,
  batchId: string,
  store: BlobStore,
  lotLabel: string,
  label: string,
  bytes?: Buffer,
) {
  const content = bytes ?? (await patternedPage(64, 48, label.length))
  await transaction(fixture.db.pool, (client) => store.publish(client, content))
  const { width, height } = await sharp(content).metadata()
  const photo = await seedPhoto(fixture, batchId, { width: width!, height: height! }, label, 0, {
    original: content,
    preview: content,
  })
  const lot = await labelledLot(fixture, batchId, lotLabel)
  await linkToLot(fixture, batchId, photo.evidence, lot.id, 1)
  return { evidence_id: photo.evidence, version_id: photo.version }
}

/**
 * What a worker restart does to the attempt: the sweep of its replacement interrupts the session
 * and revokes its capability (`interruptRunningSessions`), and the next claim issues another.
 */
export async function restartedSession(fixture: Fixture, attemptId: string) {
  assert.deepStrictEqual(await interruptRunningSessions(fixture.runner.pool, fixture.config), [
    attemptId,
  ])
  return running(fixture, attemptId)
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
