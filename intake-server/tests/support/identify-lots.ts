import { claimLotGroups, lotClaimRuns } from '#/processing/lot-claim.service.ts'
import { UNPACED } from './claim-pacing.ts'
import { assert, type TestContext } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import type {
  BatchMatchDto,
  CaptureSnapshotDto,
  MatchQuestionDto,
  ProcessingInputV7Dto,
} from '@invimport/contracts'
import { inventoryTransport } from '#/inventory/transport.ts'
import { matchReader } from '#/inventory/match-reads.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { sessionTools } from '#/agents/tools/handlers.service.ts'
import { wakePendingSessions } from '#/agents/session/session-execution.service.ts'
import { evidenceNotes } from '#/capture/context-input.ts'
import { sha256 } from '#/db/authority.ts'
import { inventoryFake, type MatchFakeRecords } from '#test/fixtures/inventory-fake.ts'
import { formedBatch, type Fixture } from './lot-pipeline.ts'

/** A reel the label names only by the distributor's house number, which the note resolves. */
export const REEL = 'Reel TK-1N4148 MPN=1N4148W-7-F MAKER=Diodes_Inc. ALIAS=TK-1N4148'

/** A reel with nothing on it that names the part. */
export const UNKNOWN = 'Reel TK-0000'

/** An InvenTree read over the owned fake, holding the records given. */
export async function fakeReader(t: TestContext, fixture: Fixture, records: MatchFakeRecords = {}) {
  const fake = await inventoryFake(fixture.db.pool)
  testCleanup(t).after(() => fake.close())
  await fake.seedMatch(records)
  const binding = { targetId: fixture.config.targetId, contextId: fixture.config.targetContextId }
  const transport = inventoryTransport({
    kind: 'protected-read-only',
    origin: fake.origin,
    ...binding,
    protectedOrigins: [fake.origin],
    credential: 'fake-only',
  })
  return matchReader({
    matchList: (operation, timeoutMs) => transport.matchList(binding, operation, timeoutMs),
    read: (operation) => transport.read(binding, operation),
    targetContextId: fixture.config.targetContextId,
  })
}

export async function matchOf(fixture: Fixture, batchId: string) {
  const read = await fixture.http(`/batches/${batchId}/match`)
  assert.strictEqual(read.status, 200, JSON.stringify(read.value))
  return read.value as BatchMatchDto
}

export async function lotMatch(fixture: Fixture, batchId: string, lotId: string) {
  return (await matchOf(fixture, batchId)).lots.find((lot) => lot.lot_id === lotId)!
}

export function openQuestion(match: BatchMatchDto, lotId: string): MatchQuestionDto | undefined {
  return match.questions.find((question) => question.lot_id === lotId && question.state === 'open')
}

/** Every lot stage's job and current attempt, with what its input sealed. */
export async function stages(fixture: Fixture, lotId: string) {
  // Lots queued since wait unclaimed until the session worker's claim groups them.
  await claimLotGroups(fixture.writer.pool, fixture.config, lotClaimRuns(), UNPACED)
  const rows = await fixture.db.pool.query<{
    stage: string
    job_id: string
    attempt_id: string
    attempt_state: string
    manifest_bytes: Buffer
    manifest_digest: Buffer
  }>(
    `SELECT j.stage, j.id AS job_id, a.id AS attempt_id, a.state AS attempt_state,
       i.manifest_bytes, i.manifest_digest
     FROM processing_job j JOIN processing_attempt a ON a.id=j.current_attempt_id
     JOIN processing_attempt_lot m ON m.attempt_id=a.id AND m.job_id=j.id
     JOIN processing_input i ON i.id=m.input_id
     WHERE j.subject_id=$1 AND j.stage IN ('research','images') ORDER BY j.stage`,
    [lotId],
  )
  return rows.rows.map((row) => {
    const input = decodeSessionInput(row.manifest_bytes, row.manifest_digest)
    return {
      stage: row.stage,
      jobId: row.job_id,
      attemptId: row.attempt_id,
      state: row.attempt_state,
      input: input as ProcessingInputV7Dto,
      mode: 'match' in input ? input.match?.mode.mode : undefined,
    }
  })
}

export async function research(fixture: Fixture, lotId: string) {
  return (await stages(fixture, lotId)).find((row) => row.stage === 'research')!
}

/** Requeues idle sessions with pending input, as the worker's wake sweep does. */
export async function wake(fixture: Fixture) {
  const scheduler = {
    getWorkflow: async () => ({ status: 'SUCCESS' }),
    enqueue: async () => undefined,
  }
  await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler as never)
}

/** The tool handlers, called with a session's capability as its tool server would. */
export function tools(fixture: Fixture) {
  return sessionTools({
    pool: fixture.runner.pool,
    writerPool: fixture.writer.pool,
    config: fixture.config,
    statusIntervalMs: 0,
    imageBudget: new Map(),
    deliveredMedia: new Map(),
    figurePreviewWaitMs: 0,
  })
}

export async function readGroupPage(fixture: Fixture, token: string) {
  const { result } = await tools(fixture).read_inbox(token, { after_seq: '0' })
  assert.ok(result.ok && result.read_token, JSON.stringify(result))
  return result.read_token
}

export async function acknowledgePage(fixture: Fixture, token: string, readToken: string) {
  const { result } = await tools(fixture).read_inbox(token, {
    after_seq: '0',
    read_token: readToken,
  })
  assert.ok(result.ok, JSON.stringify(result))
}

/** The note a lot session was sealed with, as a source it may cite. */
export function noteSource(input: ProcessingInputV7Dto) {
  const note = evidenceNotes(input.notes, input.batch_id)[0]
  return {
    kind: 'note' as const,
    note_id: note.id,
    text_sha256: sha256(Buffer.from(note.text, 'utf8')).toString('hex'),
  }
}

export function evidenceFor(values: Record<string, unknown>, source: object) {
  const evidence = { confidence: 'high', sources: [source] }
  return {
    ...(values.mpn && !values.mpn_evidence ? { mpn_evidence: evidence } : {}),
    ...(values.manufacturer && !values.manufacturer_evidence
      ? { manufacturer_evidence: evidence }
      : {}),
    ...(Array.isArray(values.aliases)
      ? {
          aliases: values.aliases.map((alias: Record<string, unknown>) => ({
            confidence: 'high',
            ...alias,
          })),
        }
      : {}),
  }
}

/** A `research-identity/1` for the session's lot, relying on its note and pinned identity. */
export function amendment(input: ProcessingInputV7Dto, values: Record<string, unknown>) {
  const source = noteSource(input)
  return {
    schema_version: 'research-identity/1',
    subject_id: input.subject_id,
    summary: 'Research amends the identity.',
    sources: [source],
    relies_on: {
      fields: ['identity'],
      sources: [
        source,
        ...input.pinned_proposal_ids.map((id) => ({ kind: 'proposal', proposal_id: id })),
      ],
    },
    ...values,
    // Each value carries its level and sources, as the contract requires.
    ...evidenceFor(values, source),
  }
}

export async function propose(fixture: Fixture, token: string, proposal: Record<string, unknown>) {
  const published = (await tools(fixture).propose(token, { proposal })) as {
    result: { ok: boolean; error?: string; id?: string; message?: string }
  }
  return published.result
}

export async function snapshot(fixture: Fixture, batchId: string) {
  return (await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto
}

/** A batch whose one lot Match is identifying, with its Research session's first turn run. */
export async function identifying(t: TestContext, note: string) {
  const batch = await formedBatch(t, { stageInputs: true, identify: true, note })
  const { fixture, batchId } = batch
  const lot = (await snapshot(fixture, batchId)).lots.find((item) => item.origin === 'agent')!
  return { batch, fixture, batchId, lot }
}
