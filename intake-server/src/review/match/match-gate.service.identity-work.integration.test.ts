import { useSystemClock } from '#test/support/clocks.ts'
import { clock } from '#/time/clock.ts'
import { randomUUID } from 'node:crypto'
import { assert, test, type TestContext, describe } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import type { BatchMatchDto, CaptureSnapshotDto, ProcessingInputV7Dto } from '@invimport/contracts'
import { inventoryTransport } from '#/inventory/transport.ts'
import { matchReader, type MatchReader } from '#/inventory/match-reads.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { applyPendingIdentityWork } from '#/processing/match/identity-work.service.ts'
import { sessionTools } from '#/agents/tools/handlers.service.ts'
import { evidenceNotes } from '#/capture/context-input.ts'
import { sha256 } from '#/db/authority.ts'
import { transaction } from '#/db/database.ts'
import type { ManualMaterial } from '#/review/model.ts'
import {
  matchStandings,
  publishValidations,
  requireMatchValidations,
  runValidations,
} from './match-gate.service.ts'
import { inventoryFake } from '#test/fixtures/inventory-fake.ts'
import { formedBatch, settleMatch, type Fixture } from '#test/support/lot-pipeline.ts'
import { running } from '#test/support/stage-sessions.ts'

useSystemClock()

describe('match-validation-identity', () => {
  /** A reel with nothing on it that names the part. */
  const UNKNOWN = 'Reel TK-0000'

  async function fakeReader(t: TestContext, fixture: Fixture): Promise<MatchReader> {
    const fake = await inventoryFake(fixture.db.pool)
    testCleanup(t).after(() => fake.close())
    await fake.seedMatch({})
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

  function tools(fixture: Fixture) {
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

  /** A `research-identity/1` for the session's lot, relying on its note and pinned identity. */
  function amendment(input: ProcessingInputV7Dto, values: Record<string, unknown>) {
    const note = evidenceNotes(input.notes, input.batch_id)[0]
    const source = {
      kind: 'note' as const,
      note_id: note.id,
      text_sha256: sha256(Buffer.from(note.text, 'utf8')).toString('hex'),
    }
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
      ...(values.mpn ? { mpn_evidence: { confidence: 'high', sources: [source] } } : {}),
      ...(values.manufacturer
        ? { manufacturer_evidence: { confidence: 'high', sources: [source] } }
        : {}),
    }
  }

  async function propose(fixture: Fixture, token: string, proposal: Record<string, unknown>) {
    const published = (await tools(fixture).propose(token, { proposal })) as {
      result: { ok: boolean; error?: string; id?: string }
    }
    return published.result
  }

  async function researchSession(fixture: Fixture, lotId: string) {
    const rows = await fixture.db.pool.query<{
      attempt_id: string
      manifest_bytes: Buffer
      manifest_digest: Buffer
    }>(
      `SELECT a.id AS attempt_id,i.manifest_bytes,i.manifest_digest
     FROM processing_job j JOIN processing_attempt a ON a.id=j.current_attempt_id
     JOIN processing_input i ON i.id=a.input_id
     WHERE j.subject_id=$1 AND j.stage='research'`,
      [lotId],
    )
    const row = rows.rows[0]
    return {
      attemptId: row.attempt_id,
      input: decodeSessionInput(row.manifest_bytes, row.manifest_digest) as ProcessingInputV7Dto,
    }
  }

  /**
   * A representative preparation command for the batch, as preparation's first step commits one:
   * only the rows the validation journal's keys need, written with constraint triggers off.
   */
  async function prepareCommand(fixture: Fixture, batchId: string) {
    const id = randomUUID()
    const client = await fixture.db.pool.connect()
    try {
      await client.query('BEGIN')
      await client.query('SET LOCAL session_replication_role = replica')
      const bytes = "'\\x7b7d'"
      await client.query(
        `INSERT INTO manual_prepare_command(id,batch_id,actor_id,deployment_id,target_id,context_id,
         dependency_bytes,dependency_digest,review_bytes,review_digest)
       VALUES ($1,$2,$3,$4,$5,$6,${bytes},sha256(${bytes}),${bytes},sha256(${bytes}))`,
        [
          id,
          batchId,
          fixture.config.actorId,
          randomUUID(),
          fixture.config.targetId,
          fixture.config.targetContextId,
        ],
      )
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
    return id
  }

  /** The selection as pass 3 sees it: the lot, to be created as a new Part. */
  function newPartMaterial(lotId: string) {
    return { effects: [{ lot_id: lotId, part_id: null }] } as unknown as ManualMaterial
  }

  async function openQuestionKind(fixture: Fixture, batchId: string, lotId: string) {
    const read = await fixture.http(`/batches/${batchId}/match`)
    const match = read.value as BatchMatchDto
    return match.questions.find(
      (question) => question.lot_id === lotId && question.state === 'open',
    )?.kind
  }

  async function refusalOf(work: Promise<unknown>) {
    try {
      await work
      return null
    } catch (error) {
      return (error as { code?: string }).code ?? (error as Error).message
    }
  }

  test('Research’s identity work and the question it opens refuse preparation and approval, and leave the question open', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true, identify: true, note: UNKNOWN })
    const { fixture, batchId } = batch
    const snapshot = (await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto
    const lot = snapshot.lots.find((item) => item.origin === 'agent')!
    const reader = await fakeReader(t, fixture)
    const deps = { processing: fixture.config, reader }
    const session = await researchSession(fixture, lot.id)
    const token = await running(fixture, session.attemptId)

    // Identifying isn't a settled outcome: pass 3 doesn't run on it.
    const identifying = await transaction(fixture.db.pool, (client) =>
      matchStandings(client, deps, batchId, newPartMaterial(lot.id), []),
    )
    assert.deepEqual(
      identifying.issues.map((value) => value.code),
      ['match_outcome_unsettled'],
    )

    // Research identifies it; the search on its keys finds nothing, a clear verdict.
    const first = await propose(
      fixture,
      token,
      amendment(session.input, { resolution: 'resolved', mpn: '1N4148', manufacturer: 'Diodes' }),
    )
    assert.strictEqual(first.ok, true, JSON.stringify(first))
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'merged',
    ])
    assert.deepEqual(await settleMatch(fixture, reader), ['clear'])

    const command = await prepareCommand(fixture, batchId)
    const gate = await transaction(fixture.db.pool, (client) =>
      matchStandings(client, deps, batchId, newPartMaterial(lot.id), []),
    )
    assert.deepEqual(gate.issues, [])
    const validations = await runValidations(
      fixture.db.pool,
      deps,
      { batchId, commandId: command },
      gate.standings,
      clock.now() + 30_000,
    )
    const issues = await transaction(fixture.db.pool, (client) =>
      publishValidations(client, fixture.config, { batchId, commandId: command }, validations),
    )
    assert.deepEqual(issues, [])
    const approve = () =>
      transaction(fixture.db.pool, (client) =>
        requireMatchValidations(client, deps, batchId, command, [lot.id]),
      )
    assert.strictEqual(await refusalOf(approve()), null)

    // Research publishes a replacing amendment: until the writer settles it, preparation is
    // blocked without pass 3 and approval refuses the earlier preparation.
    const second = await propose(
      fixture,
      token,
      amendment(session.input, { resolution: 'resolved', mpn: '1N914', manufacturer: 'Diodes' }),
    )
    assert.strictEqual(second.ok, true, JSON.stringify(second))
    const reads = await fixture.db.pool.query(
      'SELECT count(*)::int AS count FROM manual_list_read_intent',
    )
    const pending = await transaction(fixture.db.pool, (client) =>
      matchStandings(client, deps, batchId, newPartMaterial(lot.id), []),
    )
    assert.deepEqual(
      pending.issues.map((value) => value.code),
      ['match_identity_work_pending'],
    )
    assert.strictEqual(await refusalOf(approve()), 'match_identity_work_pending')

    // Settled, it opens a conflict question without a search: approval refuses it for the question.
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'question',
    ])
    assert.strictEqual(await openQuestionKind(fixture, batchId, lot.id), 'conflict')
    assert.strictEqual(await refusalOf(approve()), 'match_question_open')
    const asked = await transaction(fixture.db.pool, (client) =>
      matchStandings(client, deps, batchId, newPartMaterial(lot.id), []),
    )
    assert.deepEqual(
      asked.issues.map((value) => value.code),
      ['match_question_open'],
    )
    // No validation read ran for the lot while it was blocked, and the question is still open.
    const after = await fixture.db.pool.query(
      'SELECT count(*)::int AS count FROM manual_list_read_intent',
    )
    assert.strictEqual(after.rows[0].count, reads.rows[0].count)
    assert.strictEqual(await openQuestionKind(fixture, batchId, lot.id), 'conflict')
  })
})
