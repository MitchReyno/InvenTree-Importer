/** Helpers for the stage-briefs cases. The two files share them so each half can run on its own worker. */

import { receiptAttempts } from './stage-sessions.ts'

import { assert } from 'vitest'

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { randomUUID } from 'node:crypto'
import type {
  BriefEntryDto,
  MediaEditDto,
  MediaSnapshotDto,
  CaptureSnapshotDto,
  ProcessingInputV7Dto,
  SessionBriefPageDto,
  SessionInputDto,
} from '@invimport/contracts'
import { formedBatch, type Fixture } from './lot-pipeline.ts'
import { transaction } from '#/db/database.ts'
import { captureInTransaction } from '#/capture/capture.service.ts'
import { editMedia } from '#/media/edit.service.ts'
import { grantMedia } from '#/media/grants.ts'

import { issueSessionCapability } from '#/agents/tools/capability.service.ts'

import { deliverInstructions } from '#/agents/instructions.service.ts'

import { decodeSessionInput, briefScope } from '#/processing/session-input.ts'
import { assembleBrief } from '#/processing/brief/brief.service.ts'

import {
  closeWithin,
  syntheticSessionDriver,
  type SessionDriver,
} from '#/agents/session/session-runner.service.ts'

export type Batch = Awaited<ReturnType<typeof formedBatch>>

export interface ToolResult {
  ok: boolean
  error?: string
  revision?: string
  brief?: SessionBriefPageDto
  batch?: { revision: string }
}

export async function sealedInput(fixture: Fixture, attemptId: string) {
  const rows = await fixture.db.pool.query<{
    id: string
    manifest_bytes: Buffer
    manifest_digest: Buffer
  }>(
    `SELECT i.id,i.manifest_bytes,i.manifest_digest FROM processing_attempt a
   JOIN processing_input i ON i.id=a.input_id WHERE a.id=$1`,
    [attemptId],
  )
  const row = rows.rows[0]
  return {
    inputId: row.id,
    bytes: row.manifest_bytes,
    manifest: decodeSessionInput(row.manifest_bytes, row.manifest_digest),
  }
}

export function stageInput(manifest: SessionInputDto): ProcessingInputV7Dto {
  assert.strictEqual(manifest.schema_version, 'bench-intake-input/7')
  return manifest as ProcessingInputV7Dto
}

/** Every entry of a sealed brief whose pages are all in its manifest. */
export function inlineEntries(manifest: ProcessingInputV7Dto) {
  return manifest.brief.pages.flatMap((page) => {
    assert.ok(page.entries, `page ${page.index} is in the manifest`)
    return page.entries
  })
}

export function ofKind<K extends BriefEntryDto['kind']>(
  entries: readonly BriefEntryDto[],
  kind: K,
) {
  return entries.filter(
    (entry): entry is Extract<BriefEntryDto, { kind: K }> => entry.kind === kind,
  )
}

export async function packDigest(fixture: Fixture, stage: string) {
  const rows = await fixture.db.pool.query<{ digest: string }>(
    `SELECT encode(instruction_digest,'hex') AS digest FROM processing_stage_instructions
   WHERE profile_id='synthetic-session/1' AND stage=$1`,
    [stage],
  )
  return rows.rows[0].digest
}

/** The session's brief as it would be read now, assembled on the runner's connection. */
export async function currentBrief(fixture: Fixture, batchId: string, manifest: SessionInputDto) {
  return transaction(fixture.runner.pool, async (client) => {
    const capture = await captureInTransaction(client, fixture.config, batchId)
    return assembleBrief(client, fixture.config, capture.snapshot, briefScope(manifest))
  })
}

export async function snapshotOf(fixture: Fixture, batchId: string) {
  return (await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto
}

export async function edit(fixture: Fixture, batchId: string, change: Record<string, unknown>) {
  const before = await snapshotOf(fixture, batchId)
  const response = await fixture.http(`/batches/${batchId}/edits`, {
    expected_revision: before.revision,
    change,
  })
  assert.strictEqual(response.status, 200, JSON.stringify(response.value))
  return response.value as CaptureSnapshotDto
}

/** Puts a queued or settled session in a running turn and returns its capability. */
export async function running(fixture: Fixture, attemptId: string) {
  await fixture.db.pool.query("UPDATE processing_attempt SET state='running' WHERE id=$1", [
    attemptId,
  ])
  await fixture.db.pool.query(
    "UPDATE agent_session SET session_state='running' WHERE attempt_id=$1",
    [attemptId],
  )
  return transaction(fixture.runner.pool, (client) => issueSessionCapability(client, attemptId))
}

export async function connect(url: string, token: string) {
  const client = new Client({ name: 'stage-briefs-test', version: '1' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  )
  return client
}

export async function call(client: Client, name: string, args: Record<string, unknown>) {
  const result = await client.callTool({ name, arguments: args })
  return result.structuredContent as unknown as ToolResult
}

export async function toolNames(client: Client) {
  return (await client.listTools()).tools.map((tool) => tool.name).sort()
}

/**
 * Opens MCP clients for the test body and closes them before the fixtures go, so the tool
 * server's close never waits on an open connection.
 */
export async function withClients(
  work: (open: (url: string, token: string) => Promise<Client>) => Promise<void>,
) {
  const clients: Client[] = []
  try {
    await work(async (url, token) => {
      const client = await connect(url, token)
      clients.push(client)
      return client
    })
  } finally {
    await Promise.all(clients.map((client) => closeWithin(client, 5_000)))
  }
}

/** Whether the session's read_batch accepts an argument, from the schema it is offered. */
export async function readBatchTakes(client: Client, argument: string) {
  const tool = (await client.listTools()).tools.find((item) => item.name === 'read_batch')!
  const properties = (tool.inputSchema as { properties?: Record<string, unknown> }).properties
  return Object.hasOwn(properties ?? {}, argument)
}

export async function successorOf(batch: Batch, label: string, stage: 'research' | 'images') {
  const lot = await batch.lot(label)
  const row = (await batch.successors(lot.id)).find((item) => item.stage === stage)!
  return { lot, row }
}

export const SHARED = ['batch', 'human', 'asked', 'evidence', 'match']

/** Eight 16 KB batch notes: a brief over two pages per 32 KiB and past the manifest cap. */
export async function largeNotes(fixture: Fixture, batchId: string) {
  for (let index = 0; index < 8; index += 1) {
    await edit(fixture, batchId, {
      kind: 'note',
      subject_id: null,
      text: `${index}:${'é'.repeat(8000)}`,
    })
  }
}

export async function requeueResearch(fixture: Fixture, batchId: string, lotId: string) {
  const started = await fixture.http(`/batches/${batchId}/processing`, {
    schema_version: 'bench-intake-processing/1',
    expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
    subject_ids: [lotId],
    stages: ['research'],
  })
  assert.strictEqual(started.status, 202, JSON.stringify(started.value))
  return (await receiptAttempts(fixture, started.value))[0]
}

/** Every page of a `/7` lead's current brief, through read_batch. */
export async function allBatchPages(session: Client): Promise<SessionBriefPageDto[]> {
  const pages: SessionBriefPageDto[] = []
  let args: Record<string, unknown> = {}
  for (;;) {
    const read = await call(session, 'read_batch', args)
    assert.strictEqual(read.ok, true, JSON.stringify(read))
    pages.push(read.brief!)
    if (!read.brief!.next_page_token) {
      return pages
    }
    args = { page_token: read.brief!.next_page_token }
  }
}

export async function allPages(
  session: Client,
  lotId: string,
  first: Record<string, unknown>,
): Promise<SessionBriefPageDto[]> {
  const pages: SessionBriefPageDto[] = []
  let args: Record<string, unknown> = { lot_id: lotId, ...first }
  for (;;) {
    const read = await call(session, 'read_lot', args)
    assert.strictEqual(read.ok, true, JSON.stringify(read))
    pages.push(read.brief!)
    if (!read.brief!.next_page_token) {
      return pages
    }
    args = { lot_id: lotId, page_token: read.brief!.next_page_token }
  }
}

/** A driver that records what the turn was given, then runs the synthetic session. */
export function recording(seen: { instructions: string; tools: string[] }[]): SessionDriver {
  return async (turn, context) => {
    seen.push({ instructions: turn.instructions, tools: [...turn.tools] })
    await syntheticSessionDriver(turn, context)
  }
}

export async function stageInputsOf(fixture: Fixture, attemptIds: readonly string[]) {
  const versions: [string, string][] = []
  for (const attemptId of attemptIds) {
    const { manifest } = await sealedInput(fixture, attemptId)
    versions.push([manifest.stage, manifest.schema_version])
  }
  return versions.sort()
}

/** A group holding the batch's photo, with a saved instruction, and a batch-wide instruction. */
export async function groupedInstructions(fixture: Fixture, batchId: string) {
  // The API's own role edits media, as the media routes do, so the withdrawal runs under it.
  await grantMedia(fixture.db.pool, fixture.api.name, 'api')
  const mediaRevision = async () =>
    (
      await fixture.db.pool.query<{ revision: string }>(
        'SELECT revision::text FROM media_batch WHERE batch_id=$1',
        [batchId],
      )
    ).rows[0].revision
  const media = async (change: MediaEditDto['change']) =>
    (await editMedia(fixture.api.pool, fixture.config, batchId, randomUUID(), {
      expected_revision: await mediaRevision(),
      change,
    })) as MediaSnapshotDto
  const grouped = await media({ kind: 'group', label: 'Shelf' })
  const group = grouped.groups[0].id
  const tray = grouped.evidence[0].id
  await media({ kind: 'move', evidence_id: tray, group_id: group })
  await fixture.db.pool.query(
    `INSERT INTO capture_instruction(id,batch_id,group_id,version,text,actor_id)
   VALUES(gen_random_uuid(),$1,$2,1,'Keep the shelf together',$3),
         (gen_random_uuid(),$1,NULL,1,'Count every reel',$3)`,
    [batchId, group, fixture.identity.actor],
  )
  await deliverInstructions(fixture.api.pool, fixture.config, batchId)
  return { group, ungroup: () => media({ kind: 'ungroup', group_id: group }) }
}

/** The instruction texts a session's history shows. */
export async function historyInstructions(fixture: Fixture, batchId: string, jobId: string) {
  const history = (await fixture.http(`/batches/${batchId}/processing/${jobId}/history`)).value as {
    entries: { details: { kind: string; text?: string } }[]
  }
  assert.ok(Array.isArray(history.entries), JSON.stringify(history))
  return history.entries
    .filter((entry) => entry.details.kind === 'instruction')
    .map((entry) => entry.details.text ?? '')
    .sort()
}

/** The instruction texts a session would be given now: pending, and not withdrawn. */
export async function pendingInstructions(fixture: Fixture, lineageId: string) {
  // Read directly: `read_inbox` would give them, and given items are no longer withdrawn.
  const rows = await fixture.db.pool.query<{ text: string }>(
    `SELECT i.payload->>'text' AS text FROM agent_session_inbox i
    WHERE i.session_lineage_id=$1 AND i.kind='instruction'
      AND i.seq > coalesce((SELECT acked_seq FROM agent_session_cursor WHERE session_lineage_id=$1),0)
      AND NOT EXISTS (SELECT 1 FROM agent_session_inbox_withdrawal w WHERE w.item_id=i.id)`,
    [lineageId],
  )
  return rows.rows.map((row) => row.text).sort()
}
