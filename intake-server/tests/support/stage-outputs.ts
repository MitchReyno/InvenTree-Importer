// Shared setup for the suites that publish stage outputs: a Processing batch on PostgreSQL, its stage
// jobs, and reads of their inputs, outputs and revisions.
import assert from 'node:assert/strict'
import {
  type ProcessingInputV7Dto,
  type SessionInboxItemDto,
  type SessionRevisionV2Dto,
} from '@invimport/contracts'
import { formedBatch, type Fixture } from './lot-pipeline.ts'
import { type StageToolResult } from './stage-sessions.ts'

import { evidenceNotes } from '#/capture/context-input.ts'
import { sha256 } from '#/db/authority.ts'
import { sessionTools } from '#/agents/tools/handlers.service.ts'
import type { SessionToolOutput } from '#/agents/tools/session-tool-context.ts'
import { transaction } from '#/db/database.ts'
import { proposalCurrentnessFacts } from '#/processing/read.service.ts'
import { runSessionTurn } from '#/agents/session/session-runner.service.ts'

type Batch = Awaited<ReturnType<typeof formedBatch>>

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

export async function revisions(fixture: Fixture, lineageId: string) {
  const rows = await fixture.db.pool.query<{ payload: SessionInboxItemDto['payload'] }>(
    "SELECT payload FROM agent_session_inbox WHERE session_lineage_id=$1 AND kind='revision' ORDER BY seq",
    [lineageId],
  )
  return rows.rows.map((row) => row.payload as SessionRevisionV2Dto)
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

/** The identity is current until the change, which stales it with `reason` and cancels Research. */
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
    'cancelled',
  )
}
