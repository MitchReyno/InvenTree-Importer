// Shared setup for the suites that publish stage outputs: a Processing batch on PostgreSQL, its stage
// jobs, and reads of their outputs and revisions.
import assert from 'node:assert/strict'
import {
  type ProcessingInputV7Dto,
  type SessionInboxItemDto,
  type SessionRevisionV2Dto,
} from '@invimport/contracts'
import type { Batch, Fixture } from './lot-pipeline.ts'
import { running, type StageToolResult } from './stage-sessions.ts'

import { evidenceNotes } from '#/capture/context-input.ts'
import { sha256 } from '#/db/authority.ts'
import { sessionTools } from '#/agents/tools/handlers.service.ts'
import type { SessionToolOutput } from '#/agents/tools/session-tool-context.ts'
import { transaction } from '#/db/database.ts'
import { proposalCurrentnessFacts } from '#/processing/read.service.ts'
import { runSessionTurn } from '#/agents/session/session-runner.service.ts'

export type Result = Omit<StageToolResult, 'images'>

/** The session tools in this process, as a worker hosts them; a new one is a restarted worker. */
export function tools(batch: Pick<Batch, 'fixture'> & Partial<Pick<Batch, 'store'>>) {
  return sessionTools({
    pool: batch.fixture.runner.pool,
    writerPool: batch.fixture.writer.pool,
    config: batch.fixture.config,
    store: batch.store,
    statusIntervalMs: 0,
    imageBudget: new Map(),
    figurePreviewWaitMs: 0,
  })
}

export async function result(output: Promise<SessionToolOutput>) {
  return (await output).result as Result
}

/** The lot's note as a session cites it, and what a Research output relies on. */
export function citations(manifest: ProcessingInputV7Dto) {
  const text = evidenceNotes(manifest.notes, manifest.batch_id)[0]
  const note = {
    kind: 'note',
    note_id: text.id,
    text_sha256: sha256(Buffer.from(text.text, 'utf8')).toString('hex'),
  }
  const reliesOn = {
    fields: ['identity'],
    sources: [
      note,
      ...manifest.pinned_proposal_ids.map((id) => ({ kind: 'proposal', proposal_id: id })),
    ],
  }
  return { note, reliesOn }
}

/** The lot's stage job, with its current attempt. */
export async function stageJob(batch: Batch, label: string, stage: 'research' | 'images') {
  const lot = await batch.lot(label)
  const row = (await batch.successors(lot.id)).find((item) => item.stage === stage)!
  return { lot, jobId: row.job_id, attemptId: row.attempt_id }
}

/** The session reads and acknowledges its whole inbox; gives its capability. */
export async function acknowledgeInbox(batch: Batch, attemptId: string) {
  const session = tools(batch)
  const token = await running(batch.fixture, attemptId)
  const page = await result(session.read_inbox(token, { after_seq: '0' }))
  const { read_token } = page as { read_token?: string }
  if (read_token) {
    await result(session.read_inbox(token, { after_seq: '0', read_token }))
  }
  return token
}

export async function revisions(fixture: Fixture, lineageId: string) {
  const rows = await fixture.db.pool.query<{ payload: SessionInboxItemDto['payload'] }>(
    "SELECT payload FROM agent_session_inbox WHERE session_lineage_id=$1 AND kind='revision' ORDER BY seq",
    [lineageId],
  )
  return rows.rows.map((row) => row.payload as SessionRevisionV2Dto)
}

/** The modes a lot job's session was given as `match` items, in order. */
export async function givenModes(fixture: Fixture, jobId: string) {
  return (await revisions(fixture, jobId))
    .flatMap((item) => item.changes ?? [])
    .flatMap((change) => (change.kind === 'match' && 'mode' in change ? [change.mode] : []))
}

/** The lots a session's group was told to stop work on, by their identity holds, in order. */
export async function heldLots(fixture: Fixture, attemptId: string) {
  const group = await fixture.db.pool.query<{ id: string }>(
    'SELECT lineage_id AS id FROM processing_lot_group WHERE attempt_id=$1',
    [attemptId],
  )
  const told = await revisions(fixture, group.rows[0]!.id)
  return told
    .flatMap((item) => item.changes ?? [])
    .flatMap((change) => (change.kind === 'identity_hold' ? [change.lot_id] : []))
}

export function researchOutput(lotId: string, manifest: ProcessingInputV7Dto, values: object = {}) {
  const { note, reliesOn } = citations(manifest)
  return {
    schema_version: 'research/1',
    subject_id: lotId,
    summary: 'A 16 MHz crystal.',
    sources: [note],
    relies_on: reliesOn,
    ...values,
  }
}

/** An identity a Research job relies on, and the edit that should make it stale. */
export type StaleCase = {
  batch: Batch
  identityId: string
  researchAttempt: string
  change: () => Promise<void>
}

/** The identity is current until the change, which stales it with `reason` and makes Research wait. */
export async function changeStales(
  { batch, identityId, researchAttempt, change }: StaleCase,
  reason: string,
) {
  const staleness = async () =>
    (
      await transaction(batch.fixture.runner.pool, (client) =>
        proposalCurrentnessFacts(client, batch.batchId, [identityId]),
      )
    ).get(identityId)?.stale
  assert.equal(await staleness(), null)
  await change()
  assert.equal(await staleness(), reason)
  assert.equal(
    await runSessionTurn(batch.deps, researchAttempt, new AbortController().signal),
    'queued',
  )
}
