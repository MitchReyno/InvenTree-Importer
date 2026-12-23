import { useSystemClock } from '#test/support/clocks.ts'
import { claimLotGroups, lotClaimRuns } from '#/processing/lot-claim.service.ts'
import { UNPACED } from '#test/support/claim-pacing.ts'
import { randomUUID } from 'node:crypto'
import { assert, test, type TestContext, describe } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import type {
  BatchMatchDto,
  FieldQuestionsDto,
  CaptureSnapshotDto,
  MatchQuestionDto,
  ProcessingInputV7Dto,
} from '@invimport/contracts'
import { inventoryTransport } from '#/inventory/transport.ts'
import { matchReader } from '#/inventory/match-reads.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { applyPendingIdentityWork } from '#/processing/match/identity-work.service.ts'
import { matchGate } from '#/processing/match/gate.service.ts'
import { identityHoldsStages } from '#/processing/field-questions.service.ts'
import { validationStanding } from '#/processing/match/validation.service.ts'
import {
  matchOwningStage,
  readMatchWork,
  researchOwnedLots,
} from '#/processing/match/work.service.ts'
import { setBatchPause } from '#/agents/pause.service.ts'
import { readAgentSettings, saveAgentSettings } from '#/agents/settings.service.ts'
import { singleProvider } from '#test/support/agent-settings.ts'
import { transaction } from '#/db/database.ts'
import { proposalCurrentnessFacts } from '#/processing/read.service.ts'
import { sessionTools } from '#/agents/tools/handlers.service.ts'
import { runSessionTurn } from '#/agents/session/session-runner.service.ts'
import type { SessionTurn } from '#/agents/session/session-adapters.ts'
import { wakePendingSessions } from '#/agents/session/session-execution.service.ts'
import { evidenceNotes } from '#/capture/context-input.ts'
import { sha256 } from '#/db/authority.ts'
import { inventoryFake, type MatchFakeRecords } from '#test/fixtures/inventory-fake.ts'
import { formedBatch, settleMatch, type Fixture } from '#test/support/lot-pipeline.ts'
import { running } from '#test/support/stage-sessions.ts'

useSystemClock()

describe('identify', () => {
  /** A reel the label names only by the distributor's house number, which the note resolves. */
  const REEL = 'Reel TK-1N4148 MPN=1N4148W-7-F MAKER=Diodes_Inc. ALIAS=TK-1N4148'
  /** A reel with nothing on it that names the part. */
  const UNKNOWN = 'Reel TK-0000'

  /** An InvenTree read over the owned fake, holding the records given. */
  async function fakeReader(t: TestContext, fixture: Fixture, records: MatchFakeRecords = {}) {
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

  async function matchOf(fixture: Fixture, batchId: string) {
    const read = await fixture.http(`/batches/${batchId}/match`)
    assert.strictEqual(read.status, 200, JSON.stringify(read.value))
    return read.value as BatchMatchDto
  }

  async function lotMatch(fixture: Fixture, batchId: string, lotId: string) {
    return (await matchOf(fixture, batchId)).lots.find((lot) => lot.lot_id === lotId)!
  }

  function openQuestion(match: BatchMatchDto, lotId: string): MatchQuestionDto | undefined {
    return match.questions.find(
      (question) => question.lot_id === lotId && question.state === 'open',
    )
  }

  /** Every lot stage's job and current attempt, with what its input sealed. */
  async function stages(fixture: Fixture, lotId: string) {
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

  async function research(fixture: Fixture, lotId: string) {
    return (await stages(fixture, lotId)).find((row) => row.stage === 'research')!
  }

  /** Requeues idle sessions with pending input, as the worker's wake sweep does. */
  async function wake(fixture: Fixture) {
    const scheduler = {
      getWorkflow: async () => ({ status: 'SUCCESS' }),
      enqueue: async () => undefined,
    }
    await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler as never)
  }

  /** The tool handlers, called with a session's capability as its tool server would. */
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

  async function readGroupPage(fixture: Fixture, token: string) {
    const { result } = await tools(fixture).read_inbox(token, { after_seq: '0' })
    assert.ok(result.ok && result.read_token, JSON.stringify(result))
    return result.read_token
  }

  async function acknowledgePage(fixture: Fixture, token: string, readToken: string) {
    const { result } = await tools(fixture).read_inbox(token, {
      after_seq: '0',
      read_token: readToken,
    })
    assert.ok(result.ok, JSON.stringify(result))
  }

  /** The note a lot session was sealed with, as a source it may cite. */
  function noteSource(input: ProcessingInputV7Dto) {
    const note = evidenceNotes(input.notes, input.batch_id)[0]
    return {
      kind: 'note' as const,
      note_id: note.id,
      text_sha256: sha256(Buffer.from(note.text, 'utf8')).toString('hex'),
    }
  }

  function evidenceFor(values: Record<string, unknown>, source: object) {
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
  function amendment(input: ProcessingInputV7Dto, values: Record<string, unknown>) {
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

  async function propose(fixture: Fixture, token: string, proposal: Record<string, unknown>) {
    const published = (await tools(fixture).propose(token, { proposal })) as {
      result: { ok: boolean; error?: string; id?: string; message?: string }
    }
    return published.result
  }

  /** The inbox items a lineage was sent, oldest first. */
  async function inbox(fixture: Fixture, lineageId: string) {
    const rows = await fixture.db.pool.query<{ kind: string; payload: Record<string, unknown> }>(
      'SELECT kind,payload FROM agent_session_inbox WHERE session_lineage_id=$1 ORDER BY seq',
      [lineageId],
    )
    return rows.rows
  }

  function changesOf(items: Awaited<ReturnType<typeof inbox>>) {
    return items.flatMap((item) => (item.payload.changes ?? []) as Record<string, unknown>[])
  }

  async function settledWork(fixture: Fixture, proposalId: string) {
    const rows = await fixture.db.pool.query<{ outcome: string; label_suggestion: string | null }>(
      'SELECT outcome,label_suggestion FROM processing_identity_work_settlement WHERE proposal_id=$1',
      [proposalId],
    )
    return rows.rows[0]
  }

  async function snapshot(fixture: Fixture, batchId: string) {
    return (await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto
  }

  /** A batch whose one lot Match is identifying, with its Research session's first turn run. */
  async function identifying(t: TestContext, note: string) {
    const batch = await formedBatch(t, { stageInputs: true, identify: true, note })
    const { fixture, batchId } = batch
    const lot = (await snapshot(fixture, batchId)).lots.find((item) => item.origin === 'agent')!
    return { batch, fixture, batchId, lot }
  }

  test('a house-numbered reel is identified first, then searched and researched in full by the same session', async (t) => {
    const { batch, fixture, batchId, lot } = await identifying(t, REEL)
    const reader = await fakeReader(t, fixture)
    // The import reference lookup found nothing and Examine named no strong key: identify first.
    const before = await lotMatch(fixture, batchId, lot.id)
    assert.strictEqual(before.state, 'identifying')
    assert.strictEqual(before.outcome?.basis.kind, 'identify')
    assert.deepEqual(before.waits, ['images'])
    const queued = await stages(fixture, lot.id)
    assert.deepEqual(
      queued.map((row) => [row.stage, row.mode]),
      [['research', 'identify']],
    )
    const session = queued[0]
    assert.notStrictEqual(
      await runSessionTurn(batch.deps, session.attemptId, new AbortController().signal),
      'failed',
    )
    // The amendment waits for the writer loop; nothing is searched or queued yet.
    assert.strictEqual((await lotMatch(fixture, batchId, lot.id)).state, 'identifying')
    assert.deepEqual(await settleMatch(fixture, reader), [])
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'merged',
    ])
    const merged = await lotMatch(fixture, batchId, lot.id)
    assert.strictEqual(merged.identity_revision, '2')
    assert.strictEqual(merged.state, 'searching')
    assert.deepEqual(
      merged.keys.filter((key) => key.kind === 'mpn'),
      [{ kind: 'mpn', mpn: '1N4148W-7-F', manufacturer: 'Diodes Inc.' }],
    )
    assert.deepEqual(
      merged.merged?.map((field) => [field.field, field.value, field.stage]),
      [
        ['mpn', '1N4148W-7-F', 'research'],
        ['manufacturer', 'Diodes Inc.', 'research'],
        ['alias', 'TK-1N4148', 'research'],
      ],
    )
    // The agent-made, unedited lot takes the identified label.
    const relabelled = (await snapshot(fixture, batchId)).lots.find((item) => item.id === lot.id)!
    assert.strictEqual(relabelled.label, '1N4148W-7-F diodes (TK-1N4148)')
    // Examine hears of the fields Research added.
    const told = changesOf(await inbox(fixture, batch.leadJob)).find(
      (change) => change.kind === 'identity',
    )
    assert.deepEqual(told, {
      kind: 'identity',
      lot_id: lot.id,
      from: '1',
      to: '2',
      fields: ['mpn', 'manufacturer', 'aliases'],
    })
    // Pass 2 finds nothing: the same Research session gets full mode and Images is queued.
    assert.deepEqual(await settleMatch(fixture, reader), ['clear'])
    const after = await stages(fixture, lot.id)
    assert.deepEqual(
      after.map((row) => [row.stage, row.mode]),
      [
        ['images', 'full'],
        ['research', 'identify'],
      ],
    )
    assert.strictEqual(after.find((row) => row.stage === 'research')!.attemptId, session.attemptId)
    const mode = changesOf(await inbox(fixture, session.jobId)).find(
      (change) => change.kind === 'match' && change.mode,
    )
    assert.deepEqual(mode?.mode, { stage: 'research', mode: 'full' })
    await wake(fixture)
    assert.notStrictEqual(
      await runSessionTurn(batch.deps, session.attemptId, new AbortController().signal),
      'failed',
    )
    const published = await fixture.db.pool.query<{ kind: string }>(
      `SELECT convert_from(value_bytes,'UTF8')::jsonb->>'schema_version' AS kind
     FROM processing_proposal WHERE attempt_id=$1 ORDER BY kind`,
      [session.attemptId],
    )
    assert.deepEqual(published.rows.map((row) => row.kind).sort(), [
      'research-identity/1',
      'research/1',
    ])
    const applied = await fixture.db.pool.query<{ applied: boolean; mode: { mode: string } }>(
      'SELECT applied,mode FROM processing_attempt_mode WHERE attempt_id=$1',
      [session.attemptId],
    )
    assert.deepEqual(
      applied.rows.map((row) => [row.applied, row.mode.mode]),
      [[true, 'full']],
    )
  })

  test('an unresolved identification asks the operator, searches nothing, and starts both stages on New Part', async (t) => {
    const { batch, fixture, batchId, lot } = await identifying(t, UNKNOWN)
    const session = await research(fixture, lot.id)
    await runSessionTurn(batch.deps, session.attemptId, new AbortController().signal)
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'question',
    ])
    // No remote search runs: the question's generation settled with no reads.
    assert.deepEqual(await settleMatch(fixture), [])
    const match = await matchOf(fixture, batchId)
    const question = openQuestion(match, lot.id)!
    assert.strictEqual(question.kind, 'unresolved')
    const held = match.lots.find((item) => item.lot_id === lot.id)!
    assert.deepEqual(held.waits, ['research', 'images'])
    // Check again waits for the answer rather than searching the question away.
    const checked = await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [lot.id] })
    assert.strictEqual(checked.status, 409, JSON.stringify(checked.value))
    assert.deepEqual(
      (await stages(fixture, lot.id)).map((row) => row.stage),
      ['research'],
    )
    const answered = await fixture.http(
      `/batches/${batchId}/match/questions/${question.id}/answers`,
      {
        expected_question_revision: question.revision,
        steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'new_part' } }],
      },
    )
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    const after = await stages(fixture, lot.id)
    assert.deepEqual(
      after.map((row) => [row.stage, row.mode]),
      [
        ['images', 'full'],
        ['research', 'identify'],
      ],
    )
    // Research continues in the same session, in full mode, once it acknowledges its match item.
    assert.strictEqual(after.find((row) => row.stage === 'research')!.attemptId, session.attemptId)
    const mode = changesOf(await inbox(fixture, session.jobId)).find(
      (change) => change.kind === 'match' && change.mode,
    )
    assert.deepEqual(mode?.mode, { stage: 'research', mode: 'full' })
  })

  test('full mode after an identify-mode search is not held by the MPN Research identified, even Low', async (t) => {
    const { fixture, batchId, lot } = await identifying(t, UNKNOWN)
    const reader = await fakeReader(t, fixture)
    const gate = (stage: 'research' | 'images') =>
      transaction(fixture.api.pool, (client) => matchGate(client, lot.id, stage))
    const lowValues = async (low_confidence: 'provisional' | 'holding') => {
      const saved = await readAgentSettings(fixture.api.pool, fixture.config)
      await saveAgentSettings(fixture.api.pool, fixture.config, {
        ...singleProvider({
          expected_revision: saved.revision,
          selection: { provider: 'claude', authentication: 'api_key', model: 'claude-sonnet-5-5' },
        }),
        low_confidence,
      })
    }
    await lowValues('holding')
    const session = await research(fixture, lot.id)
    const token = await running(fixture, session.attemptId)
    // Identify-mode Research works while nothing is identified.
    assert.strictEqual((await gate('research')).allowed, true)
    const source = noteSource(session.input)
    const published = await propose(
      fixture,
      token,
      amendment(session.input, {
        resolution: 'resolved',
        mpn: '1N4148',
        manufacturer: 'Diodes',
        mpn_evidence: { confidence: 'low', sources: [source] },
      }),
    )
    assert.strictEqual(published.ok, true, JSON.stringify(published))
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'merged',
    ])
    assert.deepEqual(await settleMatch(fixture, reader), ['clear'])
    assert.notStrictEqual((await lotMatch(fixture, batchId, lot.id)).state, 'identifying')
    // Research's identity never asks, so even Low under the holding setting it is provisional:
    // the exemption for identify mode ends without holding the full work that follows.
    assert.notDeepEqual(await gate('research'), { allowed: false, reason: 'held' })
    assert.notDeepEqual(await gate('images'), { allowed: false, reason: 'held' })
    const holds = await transaction(fixture.db.pool, (client) =>
      identityHoldsStages(client, lot.id),
    )
    assert.isFalse(holds)
  })

  /** An identified lot whose Examine identity, published again, could not determine the MPN and asks. */
  async function askedForMpn(t: TestContext) {
    const { batch, fixture, batchId, lot } = await identifying(t, UNKNOWN)
    const [identity] = await batch.identities(lot.id)
    const stored = await fixture.db.pool.query<{ value: Record<string, unknown> }>(
      "SELECT convert_from(value_bytes,'UTF8')::jsonb AS value FROM processing_proposal WHERE id=$1",
      [identity.id],
    )
    const published = await propose(fixture, await running(fixture, batch.leadAttempt), {
      ...stored.rows[0].value,
      undetermined: { mpn: { why: 'The label is torn.' } },
      questions: { mpn: { prompt: 'Which part number is on the bag?', free_text: true } },
    })
    assert.strictEqual(published.ok, true, JSON.stringify(published))
    await settleMatch(fixture)
    const mpnAsked = async () => {
      const read = await fixture.http(`/batches/${batchId}/field-questions`)
      assert.strictEqual(read.status, 200, JSON.stringify(read.value))
      return (read.value as FieldQuestionsDto).questions.some(
        (question) => question.lot_id === lot.id && question.field === 'mpn',
      )
    }
    const held = () => transaction(fixture.db.pool, (client) => identityHoldsStages(client, lot.id))
    assert.isTrue(await mpnAsked())
    assert.isTrue(await held())
    return { batch, fixture, batchId, lot, mpnAsked, held }
  }

  test('an MPN Research identifies ends Examine’s question about it', async (t) => {
    const { fixture, lot, mpnAsked, held } = await askedForMpn(t)
    const session = await research(fixture, lot.id)
    const published = await propose(
      fixture,
      await running(fixture, session.attemptId),
      amendment(session.input, { resolution: 'resolved', mpn: '1N4148', manufacturer: 'Diodes' }),
    )
    assert.strictEqual(published.ok, true, JSON.stringify(published))
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'merged',
    ])
    assert.isFalse(await mpnAsked())
    assert.isFalse(await held())
  })

  test('answering Match’s unresolved question ends Examine’s question about the MPN', async (t) => {
    const { batch, fixture, batchId, lot, mpnAsked, held } = await askedForMpn(t)
    const session = await research(fixture, lot.id)
    await runSessionTurn(batch.deps, session.attemptId, new AbortController().signal)
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'question',
    ])
    const question = openQuestion(await matchOf(fixture, batchId), lot.id)!
    assert.strictEqual(question.kind, 'unresolved')
    const answered = await fixture.http(
      `/batches/${batchId}/match/questions/${question.id}/answers`,
      {
        expected_question_revision: question.revision,
        steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'new_part' } }],
      },
    )
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    assert.isFalse(await mpnAsked())
    assert.isFalse(await held())
  })

  test('a replacing amendment opens a conflict question and searches nothing, even with an alias', async (t) => {
    const { fixture, batchId, lot } = await identifying(t, UNKNOWN)
    const session = await research(fixture, lot.id)
    const token = await running(fixture, session.attemptId)
    // Examine's identity named no MPN, so the first amendment refines it.
    const first = await propose(
      fixture,
      token,
      amendment(session.input, { resolution: 'resolved', mpn: '1N4148', manufacturer: 'Diodes' }),
    )
    assert.strictEqual(first.ok, true, JSON.stringify(first))
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'merged',
    ])
    // While the search on 1N4148 is pending, Research says the markings decode to another part.
    const second = await propose(
      fixture,
      token,
      amendment(session.input, {
        resolution: 'resolved',
        mpn: '1N914',
        manufacturer: 'Diodes',
        match_notes: [
          { kind: 'alias', text: 'Cross-reference', key: { kind: 'mpn', value: '1N914' } },
        ],
      }),
    )
    assert.strictEqual(second.ok, true, JSON.stringify(second))
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'question',
    ])
    // The search requested for 1N4148 is discarded, and no search runs for the alias.
    assert.deepEqual(await settleMatch(fixture), ['discarded'])
    const match = await matchOf(fixture, batchId)
    assert.strictEqual(openQuestion(match, lot.id)?.kind, 'conflict')
    // Check again waits for the answer: it searches nothing.
    const checked = await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [lot.id] })
    assert.strictEqual(checked.status, 409, JSON.stringify(checked.value))
    assert.strictEqual((checked.value as { code: string }).code, 'match_waiting')
    assert.deepEqual(await settleMatch(fixture, await fakeReader(t, fixture)), [])
    assert.strictEqual(openQuestion(await matchOf(fixture, batchId), lot.id)?.kind, 'conflict')
    const work = async () => {
      const read = await matchOf(fixture, batchId)
      return transaction(fixture.db.pool, (client) =>
        readMatchWork(
          client,
          batchId,
          {
            lots: read.lots,
            questions: read.questions,
            jobs: [],
            liveLotIds: new Set([lot.id]),
          },
          false,
        ),
      )
    }
    // The conflict waits on the operator, under Research, which is identifying the lot.
    assert.strictEqual((await work()).research.questions, 1)
    const gate = await transaction(fixture.db.pool, (client) =>
      matchGate(
        client,
        lot.id,
        'research',
        'match' in session.input ? session.input.match : undefined,
        {
          attemptId: session.attemptId,
          lineageId: session.jobId,
        },
      ),
    )
    assert.strictEqual(gate.allowed, false)
    // Once the replacing amendment is stale, its question can't be answered and Check again may
    // search afresh.
    await fixture.db.pool.query(
      "INSERT INTO processing_proposal_stale(proposal_id,reason) VALUES ($1,'source_superseded')",
      [second.id],
    )
    const conflict = openQuestion(await matchOf(fixture, batchId), lot.id)!
    const refused = await fixture.http(
      `/batches/${batchId}/match/questions/${conflict.id}/answers`,
      {
        expected_question_revision: conflict.revision,
        steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'new_part' } }],
      },
    )
    assert.strictEqual((refused.value as { code: string }).code, 'match_waiting')
    // The rows say so too: the question waits on Match, though it is still open.
    const waiting = await work()
    assert.deepEqual(
      [waiting.research.questions, waiting.research.waiting_questions, waiting.open_questions],
      [0, 1, 1],
    )
    const again = await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [lot.id] })
    assert.strictEqual(again.status, 202, JSON.stringify(again.value))
    const held = match.lots.find((item) => item.lot_id === lot.id)!
    assert.deepEqual(
      held.merged?.filter((field) => field.field === 'mpn').map((field) => field.value),
      ['1N4148'],
    )
    assert.strictEqual(
      held.keys.some((key) => key.kind === 'mpn' && key.mpn === '1N914'),
      false,
    )
  })

  test('an amendment a correction overtook is superseded, its proposal stale and its session told', async (t) => {
    const { fixture, batchId, lot } = await identifying(t, REEL)
    const session = await research(fixture, lot.id)
    const token = await running(fixture, session.attemptId)
    const published = await propose(
      fixture,
      token,
      amendment(session.input, {
        resolution: 'resolved',
        mpn: '1N4148W-7-F',
        manufacturer: 'Diodes',
      }),
    )
    assert.strictEqual(published.ok, true, JSON.stringify(published))
    // A second one waits for the first.
    const again = await propose(
      fixture,
      token,
      amendment(session.input, { resolution: 'resolved', mpn: '1N4148W-7-F' }),
    )
    assert.strictEqual(again.ok, false)
    assert.strictEqual(again.error, 'stale')
    // The operator corrects the reading Examine's identity rests on before the writer runs.
    const before = await snapshot(fixture, batchId)
    const observation = before.evidence_observations!.find(
      (item) => item.id === lot.evidence_observation_ids![0],
    )!
    const corrected = await fixture.http(`/batches/${batchId}/edits`, {
      expected_revision: before.revision,
      change: {
        kind: 'observation',
        observation_id: observation.id,
        evidence_version_id: observation.evidence_version_id,
        page: observation.page,
        region: observation.region,
        readings: { markings: ['TK-1N4148A'] },
      },
    })
    assert.strictEqual(corrected.status, 200, JSON.stringify(corrected.value))
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'superseded',
    ])
    assert.strictEqual((await settledWork(fixture, published.id!)).outcome, 'superseded')
    const stale = await fixture.db.pool.query(
      'SELECT 1 FROM processing_proposal_stale WHERE proposal_id=$1',
      [published.id],
    )
    assert.strictEqual(stale.rowCount, 1)
    // The label stays, nothing is searched, and the session hears of the current revision.
    assert.strictEqual(
      (await snapshot(fixture, batchId)).lots.find((item) => item.id === lot.id)!.label,
      lot.label,
    )
    const told = changesOf(await inbox(fixture, session.jobId)).find(
      (change) => change.kind === 'identity',
    )
    assert.strictEqual(told?.from, '1')
    // The pending marker is cleared, so the session may publish against the revision it is told.
    assert.strictEqual(
      (
        await fixture.db.pool.query(
          `SELECT 1 FROM processing_identity_work w WHERE w.lot_id=$1 AND NOT EXISTS (
         SELECT 1 FROM processing_identity_work_settlement s WHERE s.proposal_id=w.proposal_id)`,
          [lot.id],
        )
      ).rowCount,
      0,
    )
  })

  test('an amendment committed before a crash is applied once by the next writer pass, with its search', async (t) => {
    const { fixture, batchId, lot } = await identifying(t, REEL)
    const reader = await fakeReader(t, fixture)
    const session = await research(fixture, lot.id)
    const token = await running(fixture, session.attemptId)
    const published = await propose(
      fixture,
      token,
      amendment(session.input, {
        resolution: 'resolved',
        mpn: '1N4148W-7-F',
        manufacturer: 'Diodes',
      }),
    )
    assert.strictEqual(published.ok, true, JSON.stringify(published))
    // The runner's commit stands; the writer that would have applied it never ran. Its stages wait.
    const held = await stages(fixture, lot.id)
    assert.deepEqual(
      held.map((row) => row.stage),
      ['research'],
    )
    assert.deepEqual(await settleMatch(fixture, reader), [])
    // The next writer pass finds it by its proposal and applies it once, with the search request.
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'merged',
    ])
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [])
    assert.strictEqual((await lotMatch(fixture, batchId, lot.id)).state, 'searching')
    assert.deepEqual(await settleMatch(fixture, reader), ['clear'])
  })

  test('an edited lot keeps its label and gets the identified one as a suggestion', async (t) => {
    const { fixture, batchId, lot } = await identifying(t, REEL)
    const session = await research(fixture, lot.id)
    const token = await running(fixture, session.attemptId)
    const before = await snapshot(fixture, batchId)
    const renamed = await fixture.http(`/batches/${batchId}/edits`, {
      expected_revision: before.revision,
      change: { kind: 'lot', id: lot.id, label: 'Diode reel' },
    })
    assert.strictEqual(renamed.status, 200, JSON.stringify(renamed.value))
    const published = await propose(
      fixture,
      token,
      amendment(session.input, {
        resolution: 'resolved',
        mpn: '1N4148W-7-F',
        manufacturer: 'Diodes Inc.',
        aliases: [
          { value: 'TK-1N4148', kind: 'house_number', sources: [noteSource(session.input)] },
        ],
      }),
    )
    assert.strictEqual(published.ok, true, JSON.stringify(published))
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'merged',
    ])
    assert.strictEqual(
      (await snapshot(fixture, batchId)).lots.find((item) => item.id === lot.id)!.label,
      'Diode reel',
    )
    assert.strictEqual(
      (await settledWork(fixture, published.id!)).label_suggestion,
      '1N4148W-7-F diodes (TK-1N4148)',
    )
  })

  test('a stock quantity change before the answer asks anew, and the decision covers the quantity its question showed', async (t) => {
    const { fixture, batchId, lot } = await identifying(t, REEL)
    const reader = await fakeReader(t, fixture, {
      parts: [{ pk: 3104, name: '1N4148W-7-F' }],
      manufacturerParts: [
        {
          pk: 5104,
          part: 3104,
          manufacturer: 61,
          manufacturer_name: 'Diodes Inc.',
          mpn: '1N4148W-7-F',
        },
      ],
      stock: [{ pk: 900, part: 3104, batch: 'B1', quantity: '5' }],
    })
    // Research identifies the reel, with its batch code, so Match reads that Part's stock with it.
    const session = await research(fixture, lot.id)
    const published = await propose(
      fixture,
      await running(fixture, session.attemptId),
      amendment(session.input, {
        resolution: 'resolved',
        mpn: '1N4148W-7-F',
        manufacturer: 'Diodes Inc.',
        aliases: [{ value: 'B1', kind: 'batch_code', sources: [noteSource(session.input)] }],
      }),
    )
    assert.strictEqual(published.ok, true, JSON.stringify(published))
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'merged',
    ])
    await settleMatch(fixture, reader)
    const stockOf = (question: MatchQuestionDto | undefined) =>
      JSON.stringify(question?.candidates ?? []).match(/"quantity":"([0-9.]+)"/)?.[1]
    const shown = openQuestion(await matchOf(fixture, batchId), lot.id)!
    assert.strictEqual(stockOf(shown), '5')

    // The stock changes to 7 and Check again runs before the operator answers.
    await fixture.db.pool.query("UPDATE fake_match_stock SET quantity='7' WHERE pk=900")
    const check = await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [lot.id] })
    assert.strictEqual(check.status, 202, JSON.stringify(check.value))
    await settleMatch(fixture, reader)
    // The question that showed 5 is replaced: answering it is refused.
    const stale = await fixture.http(`/batches/${batchId}/match/questions/${shown.id}/answers`, {
      expected_question_revision: shown.revision,
      steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'add_stock_1' } }],
    })
    assert.strictEqual(stale.status, 409, JSON.stringify(stale.value))
    assert.strictEqual(stale.value.code, 'stale_question')
    const asked = openQuestion(await matchOf(fixture, batchId), lot.id)!
    assert.notStrictEqual(asked.id, shown.id)
    assert.strictEqual(stockOf(asked), '7')
    const answered = await fixture.http(`/batches/${batchId}/match/questions/${asked.id}/answers`, {
      expected_question_revision: asked.revision,
      steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'add_stock_1' } }],
    })
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    // Pass 3 measures the stock against the quantity the answered question showed.
    const standing = await transaction(fixture.db.pool, (client) =>
      validationStanding(client, lot.id, { kind: 'existing', pk: '3104' }),
    )
    assert.ok('standing' in standing, 'refusal' in standing ? standing.refusal.code : '')
    assert.strictEqual(standing.standing.covered.get('3104')?.stock.get('900'), '7')
  })

  test('an amendment to one of two lots sharing a draft Part leaves the Part and the other lot as they were', async (t) => {
    const batch = await formedBatch(t, {
      stageInputs: true,
      identify: true,
      note: `${REEL}; ${UNKNOWN}`,
    })
    const { fixture, batchId } = batch
    const lots = (await snapshot(fixture, batchId)).lots.filter((item) => item.origin === 'agent')
    const [a, b] = lots
    // The operator links B to A's draft Part, so they share it.
    const before = await snapshot(fixture, batchId)
    const shared = await fixture.http(`/batches/${batchId}/edits`, {
      expected_revision: before.revision,
      change: { kind: 'lot', id: b.id, part_subject_id: a.part_subject_id },
    })
    assert.strictEqual(shared.status, 200, JSON.stringify(shared.value))
    await settleMatch(fixture)
    const partBefore = (await snapshot(fixture, batchId)).parts.find(
      (part) => part.id === a.part_subject_id,
    )
    const bBefore = await lotMatch(fixture, batchId, b.id)
    const session = await research(fixture, a.id)
    const token = await running(fixture, session.attemptId)
    const published = await propose(
      fixture,
      token,
      amendment(session.input, {
        resolution: 'resolved',
        mpn: '1N4148W-7-F',
        manufacturer: 'Diodes',
      }),
    )
    assert.strictEqual(published.ok, true, JSON.stringify(published))
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'merged',
    ])
    const after = await snapshot(fixture, batchId)
    assert.deepEqual(
      after.parts.find((part) => part.id === a.part_subject_id),
      partBefore,
    )
    const bAfter = await lotMatch(fixture, batchId, b.id)
    assert.deepEqual(
      [bAfter.outcome, bAfter.identity_revision, bAfter.generation],
      [bBefore.outcome, bBefore.identity_revision, bBefore.generation],
    )
  })

  test('a match note alias found in full mode searches again, and a new candidate holds Research and Images', async (t) => {
    const { batch, fixture, batchId, lot } = await identifying(t, REEL)
    const reader = await fakeReader(t, fixture, {
      parts: [{ pk: 914, name: 'Small signal diode', ipn: 'DIO-0914' }],
      manufacturerParts: [
        {
          pk: 9141,
          part: 914,
          mpn: '1N914',
          manufacturer: 7,
          manufacturer_name: 'Diodes Incorporated',
        },
      ],
    })
    const session = await research(fixture, lot.id)
    const token = await running(fixture, session.attemptId)
    // A note before the first amendment is no reason to search.
    const early = await propose(fixture, token, {
      ...amendment(session.input, {}),
      schema_version: 'research/1',
      match_notes: [
        { kind: 'alias', text: 'Cross-reference', key: { kind: 'mpn', value: '1N914' } },
      ],
    })
    assert.strictEqual(early.ok, false, 'research/1 waits for Match in identify mode')
    const first = await propose(
      fixture,
      token,
      amendment(session.input, {
        resolution: 'resolved',
        mpn: '1N4148W-7-F',
        manufacturer: 'Diodes',
      }),
    )
    assert.strictEqual(first.ok, true, JSON.stringify(first))
    await applyPendingIdentityWork(fixture.writer.pool, fixture.config)
    assert.deepEqual(await settleMatch(fixture, reader), ['clear'])
    // Research gets full mode; once it acknowledges it, its match note adds the cross-reference.
    await acknowledgePage(fixture, token, await readGroupPage(fixture, token))
    const noted = await propose(fixture, token, {
      ...amendment(session.input, {}),
      schema_version: 'research/1',
      summary: 'Equivalent of 1N914.',
      match_notes: [
        {
          kind: 'alias',
          text: 'Cross-reference 1N914',
          key: { kind: 'cross_reference', value: '1N914' },
        },
      ],
    })
    assert.strictEqual(noted.ok, true, JSON.stringify(noted))
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'merged',
    ])
    const searching = await lotMatch(fixture, batchId, lot.id)
    // A match note adds keys without changing what the lot is.
    assert.strictEqual(searching.identity_revision, '2')
    assert.deepEqual(await settleMatch(fixture, reader), ['question'])
    assert.strictEqual(openQuestion(await matchOf(fixture, batchId), lot.id)?.kind, 'candidates')
    // Images, queued by the clear search, is held at its claim while the question is open.
    const images = (await stages(fixture, lot.id)).find((row) => row.stage === 'images')!
    assert.strictEqual(
      await runSessionTurn(batch.deps, images.attemptId, new AbortController().signal),
      'queued',
    )
    // The candidate came from Research's note: once that note's proposal is stale, the question
    // can't be answered from it.
    const asked = openQuestion(await matchOf(fixture, batchId), lot.id)!
    await fixture.db.pool.query(
      "INSERT INTO processing_proposal_stale(proposal_id,reason) VALUES ($1,'source_superseded')",
      [noted.id],
    )
    const stale = await fixture.http(`/batches/${batchId}/match/questions/${asked.id}/answers`, {
      expected_question_revision: asked.revision,
      steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'add_stock_1' } }],
    })
    assert.strictEqual((stale.value as { code: string }).code, 'match_waiting')
    // The held lot's Research stops: it can't publish until its mode arrives.
    const refused = await propose(fixture, token, {
      ...amendment(session.input, {}),
      schema_version: 'research/1',
      summary: 'More research.',
    })
    assert.strictEqual(refused.ok, false)
    assert.strictEqual(refused.error, 'stale')
  })

  test('a match item a newer search or question overtook is acknowledged as obsolete, and the settled one reissued', async (t) => {
    const { fixture, batchId, lot } = await identifying(t, UNKNOWN)
    const session = await research(fixture, lot.id)
    const token = await running(fixture, session.attemptId)
    const unresolved = await propose(
      fixture,
      token,
      amendment(session.input, { resolution: 'unresolved', tried: ['Read the label.'] }),
    )
    assert.strictEqual(unresolved.ok, true, JSON.stringify(unresolved))
    await applyPendingIdentityWork(fixture.writer.pool, fixture.config)
    const question = openQuestion(await matchOf(fixture, batchId), lot.id)!
    const decide = async (asked: MatchQuestionDto) => {
      const answered = await fixture.http(
        `/batches/${batchId}/match/questions/${asked.id}/answers`,
        {
          expected_question_revision: asked.revision,
          steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'new_part' } }],
        },
      )
      assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    }
    await decide(question)
    // Before Research acknowledges its match item, Check again settles with the same result.
    const checked = await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [lot.id] })
    assert.strictEqual(checked.status, 202, JSON.stringify(checked.value))
    assert.deepEqual(await settleMatch(fixture), ['keep'])
    const items = changesOf(await inbox(fixture, session.jobId)).filter(
      (change) => change.kind === 'match' && change.mode,
    )
    // The mode is reissued for the settled generation, under the same outcome revision.
    assert.strictEqual(items.length, 2)
    assert.strictEqual(items[0].to, items[1].to)
    assert.notStrictEqual(items[0].generation, items[1].generation)
    // Then the operator decides again, which opens a question before Research acknowledges.
    const pendingPage = await readGroupPage(fixture, token)
    const reopened = await fixture.http(`/batches/${batchId}/match/lots/${lot.id}/question`, {})
    assert.strictEqual(reopened.status, 200, JSON.stringify(reopened.value))
    await acknowledgePage(fixture, token, pendingPage)
    const applied = await fixture.db.pool.query<{ applied: boolean }>(
      'SELECT applied FROM processing_attempt_mode WHERE attempt_id=$1 ORDER BY generation',
      [session.attemptId],
    )
    // Neither item applies while the question is open: no mode, and no continuation owed.
    assert.deepEqual(
      applied.rows.map((row) => row.applied),
      [false, false],
    )
    // Answered again, the new decision's item is the one that applies.
    await decide(openQuestion(await matchOf(fixture, batchId), lot.id)!)
    await acknowledgePage(fixture, token, await readGroupPage(fixture, token))
    const latest = await fixture.db.pool.query<{ applied: boolean }>(
      'SELECT applied FROM processing_attempt_mode WHERE attempt_id=$1 ORDER BY acknowledged_at, generation',
      [session.attemptId],
    )
    assert.deepEqual(
      latest.rows.map((row) => row.applied),
      [false, false, true],
    )
  })

  test('a held identify lot’s chat stays pending, and a second identity change before the resume holds it', async (t) => {
    const { batch, fixture, batchId, lot } = await identifying(t, REEL)
    const session = await research(fixture, lot.id)
    const parked = await runSessionTurn(batch.deps, session.attemptId, new AbortController().signal)
    const sessionState = async () =>
      (
        await fixture.db.pool.query<{ state: string }>(
          'SELECT session_state AS state FROM agent_session WHERE attempt_id=$1',
          [session.attemptId],
        )
      ).rows[0].state
    // While the amendment waits, the operator writes to the session.
    const chat = await fixture.http(`/batches/${batchId}/processing/${session.jobId}/inbox`, {
      idempotency_key: randomUUID(),
      text: 'Is it the W variant?',
    })
    assert.strictEqual(chat.status < 300, true, JSON.stringify(chat.value))
    await wake(fixture)
    // The chat alone doesn't run a turn: the lot waits for Match.
    assert.strictEqual(await sessionState(), parked)
    assert.notStrictEqual(parked, 'queued')
    await applyPendingIdentityWork(fixture.writer.pool, fixture.config)
    const reader = await fakeReader(t, fixture)
    assert.deepEqual(await settleMatch(fixture, reader), ['clear'])
    await wake(fixture)
    // Before the session resumes, Check again on a changed binding requests another search.
    const checked = await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [lot.id] })
    assert.strictEqual(checked.status, 202, JSON.stringify(checked.value))
    assert.strictEqual(
      await runSessionTurn(batch.deps, session.attemptId, new AbortController().signal),
      'queued',
    )
    assert.deepEqual(await settleMatch(fixture, reader), ['keep'])
    await wake(fixture)
    // Now it resumes, with the chat delivered and its mode applied.
    assert.notStrictEqual(
      await runSessionTurn(batch.deps, session.attemptId, new AbortController().signal),
      'queued',
    )
  })

  test('an amendment that went stale before the writer ran is superseded, not merged', async (t) => {
    const { fixture, lot } = await identifying(t, REEL)
    const session = await research(fixture, lot.id)
    const token = await running(fixture, session.attemptId)
    const published = await propose(
      fixture,
      token,
      amendment(session.input, {
        resolution: 'resolved',
        mpn: '1N4148W-7-F',
        manufacturer: 'Diodes',
      }),
    )
    assert.strictEqual(published.ok, true, JSON.stringify(published))
    // Something it rests on changed after publication, as a replaced note would make it.
    await fixture.db.pool.query(
      "INSERT INTO processing_proposal_stale(proposal_id,reason) VALUES ($1,'source_superseded')",
      [published.id],
    )
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'superseded',
    ])
    assert.strictEqual(
      (
        await fixture.db.pool.query(
          'SELECT identity_revision::text AS r FROM processing_match WHERE lot_id=$1',
          [lot.id],
        )
      ).rows[0].r,
      '1',
    )
  })

  test('a session that acknowledged its mode and then crashed is woken to continue', async (t) => {
    const { fixture, batchId, lot } = await identifying(t, UNKNOWN)
    const session = await research(fixture, lot.id)
    const token = await running(fixture, session.attemptId)
    const unresolved = await propose(
      fixture,
      token,
      amendment(session.input, { resolution: 'unresolved', tried: ['Read the label.'] }),
    )
    assert.strictEqual(unresolved.ok, true, JSON.stringify(unresolved))
    await applyPendingIdentityWork(fixture.writer.pool, fixture.config)
    const question = openQuestion(await matchOf(fixture, batchId), lot.id)!
    const answered = await fixture.http(
      `/batches/${batchId}/match/questions/${question.id}/answers`,
      {
        expected_question_revision: question.revision,
        steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'new_part' } }],
      },
    )
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    // The session acknowledges everything through read_inbox, then its worker dies mid-turn.
    await acknowledgePage(fixture, token, await readGroupPage(fixture, token))
    await fixture.db.pool.query(
      "UPDATE agent_session SET session_state='interrupted' WHERE attempt_id=$1",
      [session.attemptId],
    )
    // Nothing is left in its inbox, but the mode it applied is owed a turn.
    await wake(fixture)
    const state = await fixture.db.pool.query<{ session_state: string }>(
      'SELECT session_state FROM agent_session WHERE attempt_id=$1',
      [session.attemptId],
    )
    assert.strictEqual(state.rows[0].session_state, 'queued')
  })

  test('an amendment published before Capture rebound the lot is superseded, not merged', async (t) => {
    const { fixture, batchId, lot } = await identifying(t, REEL)
    const session = await research(fixture, lot.id)
    const token = await running(fixture, session.attemptId)
    const published = await propose(
      fixture,
      token,
      amendment(session.input, {
        resolution: 'resolved',
        mpn: '1N4148W-7-F',
        manufacturer: 'Diodes',
      }),
    )
    assert.strictEqual(published.ok, true, JSON.stringify(published))
    // The operator gives the lot a draft Part before the writer runs or the sweep notices.
    const before = await snapshot(fixture, batchId)
    const added = await fixture.http(`/batches/${batchId}/edits`, {
      expected_revision: before.revision,
      change: { kind: 'add_part', label: 'Diodes' },
    })
    assert.strictEqual(added.status, 200, JSON.stringify(added.value))
    const withPart = await snapshot(fixture, batchId)
    const part = withPart.parts.find((item) => item.label === 'Diodes')!
    const linked = await fixture.http(`/batches/${batchId}/edits`, {
      expected_revision: withPart.revision,
      change: { kind: 'lot', id: lot.id, part_subject_id: part.id },
    })
    assert.strictEqual(linked.status, 200, JSON.stringify(linked.value))
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'superseded',
    ])
  })

  test('a house number in a full-mode match note is searched, and a Part found by it holds Images', async (t) => {
    const { batch, fixture, batchId, lot } = await identifying(t, REEL)
    const reader = await fakeReader(t, fixture)
    await runSessionTurn(
      batch.deps,
      (await research(fixture, lot.id)).attemptId,
      new AbortController().signal,
    )
    await applyPendingIdentityWork(fixture.writer.pool, fixture.config)
    assert.deepEqual(await settleMatch(fixture, reader), ['clear'])
    // InvenTree then holds a Part under the distributor's number; Research names it in full mode.
    const withSku = await fakeReader(t, fixture, {
      parts: [{ pk: 4148, name: 'Switching diode', ipn: 'DIO-4148' }],
      supplierParts: [{ pk: 41481, part: 4148, sku: 'TK-0001', supplier: 9, supplier_name: 'Tek' }],
    })
    const session = await research(fixture, lot.id)
    const token = await running(fixture, session.attemptId)
    await acknowledgePage(fixture, token, await readGroupPage(fixture, token))
    const noted = await propose(fixture, token, {
      ...amendment(session.input, {}),
      schema_version: 'research/1',
      summary: 'The reel also carries the distributor number TK-0001.',
      match_notes: [
        {
          kind: 'alias',
          text: 'Distributor number',
          key: { kind: 'house_number', value: 'TK-0001' },
        },
      ],
    })
    assert.strictEqual(noted.ok, true, JSON.stringify(noted))
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'merged',
    ])
    assert.deepEqual(await settleMatch(fixture, withSku), ['question'])
    assert.strictEqual(openQuestion(await matchOf(fixture, batchId), lot.id)?.kind, 'candidates')
    const images = (await stages(fixture, lot.id)).find((row) => row.stage === 'images')!
    assert.strictEqual(
      await runSessionTurn(batch.deps, images.attemptId, new AbortController().signal),
      'queued',
    )
  })

  test('after New Part, a new identity with nothing to search with is identified afresh', async (t) => {
    const { batch, fixture, batchId, lot } = await identifying(t, UNKNOWN)
    const session = await research(fixture, lot.id)
    await runSessionTurn(batch.deps, session.attemptId, new AbortController().signal)
    await applyPendingIdentityWork(fixture.writer.pool, fixture.config)
    const question = openQuestion(await matchOf(fixture, batchId), lot.id)!
    const answered = await fixture.http(
      `/batches/${batchId}/match/questions/${question.id}/answers`,
      {
        expected_question_revision: question.revision,
        steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'new_part' } }],
      },
    )
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    assert.deepEqual((await lotMatch(fixture, batchId, lot.id)).outcome?.basis, {
      kind: 'decision',
      decision: 'new_part',
    })
    // Examine publishes the lot's identity again, still with no strong key.
    const [identity] = await batch.identities(lot.id)
    const value = await fixture.db.pool.query<{ value: Record<string, unknown> }>(
      "SELECT convert_from(value_bytes,'UTF8')::jsonb AS value FROM processing_proposal WHERE id=$1",
      [identity.id],
    )
    const lead = await running(fixture, batch.leadAttempt)
    const republished = await propose(fixture, lead, value.rows[0].value)
    assert.strictEqual(republished.ok, true, JSON.stringify(republished))
    assert.deepEqual(await settleMatch(fixture), ['identify'])
    const after = await lotMatch(fixture, batchId, lot.id)
    assert.strictEqual(after.state, 'identifying')
    const now = await stages(fixture, lot.id)
    assert.strictEqual(now.find((row) => row.stage === 'research')?.mode, 'identify')
    // Images queued under New Part doesn't run under the new identity.
    const images = now.find((row) => row.stage === 'images')
    if (images) {
      const claimed = await runSessionTurn(
        batch.deps,
        images.attemptId,
        new AbortController().signal,
      )
      assert.ok(['queued', 'cancelled'].includes(String(claimed)), String(claimed))
    }
  })

  test('after Capture rebinds a lot, its session publishes nothing and what it published reads stale', async (t) => {
    const { batch, fixture, batchId, lot } = await identifying(t, REEL)
    const reader = await fakeReader(t, fixture)
    await runSessionTurn(
      batch.deps,
      (await research(fixture, lot.id)).attemptId,
      new AbortController().signal,
    )
    await applyPendingIdentityWork(fixture.writer.pool, fixture.config)
    assert.deepEqual(await settleMatch(fixture, reader), ['clear'])
    // Research acknowledges full mode and publishes.
    const session = await research(fixture, lot.id)
    const token = await running(fixture, session.attemptId)
    await acknowledgePage(fixture, token, await readGroupPage(fixture, token))
    const full = {
      ...amendment(session.input, {}),
      schema_version: 'research/1',
      summary: 'A switching diode.',
    }
    const published = await propose(fixture, token, full)
    assert.strictEqual(published.ok, true, JSON.stringify(published))
    // The operator gives the lot a draft Part before the drift sweep runs.
    const before = await snapshot(fixture, batchId)
    const added = await fixture.http(`/batches/${batchId}/edits`, {
      expected_revision: before.revision,
      change: { kind: 'add_part', label: 'Diodes' },
    })
    assert.strictEqual(added.status, 200, JSON.stringify(added.value))
    const withPart = await snapshot(fixture, batchId)
    const linked = await fixture.http(`/batches/${batchId}/edits`, {
      expected_revision: withPart.revision,
      change: {
        kind: 'lot',
        id: lot.id,
        part_subject_id: withPart.parts.find((item) => item.label === 'Diodes')!.id,
      },
    })
    assert.strictEqual(linked.status, 200, JSON.stringify(linked.value))
    const refused = await propose(fixture, token, { ...full, summary: 'More.' })
    assert.strictEqual(refused.ok, false)
    assert.strictEqual(refused.error, 'stale')
    const facts = await transaction(fixture.db.pool, (client) =>
      proposalCurrentnessFacts(client, batchId, [published.id!]),
    )
    assert.ok(facts.get(published.id!)?.stale)
  })

  test('an Examine lot whose draft confirms an MPN Match never searched takes the operator’s identity, and Research can’t amend it from before', async (t) => {
    const { batch, fixture, batchId, lot } = await identifying(t, REEL)
    const session = await research(fixture, lot.id)
    const token = await running(fixture, session.attemptId)
    // The operator gives the lot a draft confirming 1N4148 by a manufacturer they chose.
    const company = randomUUID()
    const category = randomUUID()
    const context = fixture.config.targetContextId
    for (const [id, model, pk, label, mapping] of [
      [category, 'category', '81', 'Diodes', { kind: 'category' }],
      [
        company,
        'company',
        '61',
        'Diodes Inc.',
        { kind: 'company', manufacturer: true, supplier: false },
      ],
    ] as const) {
      await fixture.db.pool.query(
        `INSERT INTO capture_observation(id,batch_id,target_id,target_context_id,model,pk,label,observed_at,mapping)
       VALUES ($1,$2,$3,$4,$5,$6,$7,now(),$8)`,
        [id, batchId, fixture.config.targetId, context, model, pk, label, mapping],
      )
    }
    const before = await snapshot(fixture, batchId)
    await fixture.http(`/batches/${batchId}/edits`, {
      expected_revision: before.revision,
      change: { kind: 'add_part', label: 'Diode' },
    })
    const withPart = await snapshot(fixture, batchId)
    const part = withPart.parts.find((item) => item.label === 'Diode')!
    const ref = (id: string, model: 'category' | 'company', pk: string) => ({
      observation_id: id,
      target_context_id: context,
      model,
      pk,
    })
    const confirmed = await fixture.http(`/batches/${batchId}/edits`, {
      expected_revision: withPart.revision,
      change: {
        kind: 'part',
        id: part.id,
        choice: {
          mode: 'create',
          spec: {
            name: '1N4148',
            category: ref(category, 'category', '81'),
            parameters: [],
            manufacturer: { company: ref(company, 'company', '61'), mpn: '1N4148' },
            supplier: null,
            tags: [],
          },
        },
      },
    })
    assert.strictEqual(confirmed.status, 200, JSON.stringify(confirmed.value))
    const linked = await snapshot(fixture, batchId)
    const link = await fixture.http(`/batches/${batchId}/edits`, {
      expected_revision: linked.revision,
      change: { kind: 'lot', id: lot.id, part_subject_id: part.id },
    })
    assert.strictEqual(link.status, 200, JSON.stringify(link.value))
    // The relink stales Examine's identity; Examine publishes it again.
    const [identity] = await batch.identities(lot.id)
    const value = await fixture.db.pool.query<{ value: Record<string, unknown> }>(
      "SELECT convert_from(value_bytes,'UTF8')::jsonb AS value FROM processing_proposal WHERE id=$1",
      [identity.id],
    )
    const republished = await propose(
      fixture,
      await running(fixture, batch.leadAttempt),
      value.rows[0].value,
    )
    assert.strictEqual(republished.ok, true, JSON.stringify(republished))
    // The draft's MPN and maker are a key Match never searched: they correct the lot's identity,
    // and Match searches them.
    const corrected = (await matchOf(fixture, batchId)).lots.find((item) => item.lot_id === lot.id)!
    assert.strictEqual(corrected.identity.kind, 'operator')
    assert.deepEqual(
      corrected.keys.filter((key) => key.kind === 'mpn'),
      [{ kind: 'mpn', mpn: '1N4148', manufacturer: 'Diodes Inc.', manufacturer_pk: '61' }],
    )
    await settleMatch(fixture)
    // Research, sealed under Examine's identity, can't amend the operator's.
    const published = await propose(
      fixture,
      token,
      amendment(session.input, {
        resolution: 'resolved',
        mpn: '1N4148W-7-F',
        manufacturer: 'Diodes Inc.',
      }),
    )
    assert.strictEqual(published.ok, false, JSON.stringify(published))
    assert.strictEqual(published.error, 'validation_failed', JSON.stringify(published))
    const membership = await fixture.db.pool.query(
      'SELECT state FROM processing_attempt_lot WHERE attempt_id=$1 AND job_id=$2',
      [session.attemptId, session.jobId],
    )
    assert.notStrictEqual(membership.rows[0].state, 'active')
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [])
  })

  test('an unresolved amendment naming another part opens a conflict and leaves the identity as it was', async (t) => {
    const { fixture, batchId, lot } = await identifying(t, UNKNOWN)
    const session = await research(fixture, lot.id)
    const token = await running(fixture, session.attemptId)
    const first = await propose(
      fixture,
      token,
      amendment(session.input, { resolution: 'resolved', mpn: '1N4148', manufacturer: 'Diodes' }),
    )
    assert.strictEqual(first.ok, true, JSON.stringify(first))
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'merged',
    ])
    const unresolved = await propose(
      fixture,
      token,
      amendment(session.input, {
        resolution: 'unresolved',
        mpn: '1N914',
        tried: ['Read the label.'],
      }),
    )
    assert.strictEqual(unresolved.ok, true, JSON.stringify(unresolved))
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'question',
    ])
    await settleMatch(fixture)
    const question = openQuestion(await matchOf(fixture, batchId), lot.id)!
    assert.strictEqual(question.kind, 'conflict')
    const answered = await fixture.http(
      `/batches/${batchId}/match/questions/${question.id}/answers`,
      {
        expected_question_revision: question.revision,
        steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'new_part' } }],
      },
    )
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    const after = await lotMatch(fixture, batchId, lot.id)
    assert.deepEqual(
      after.merged?.filter((field) => field.field === 'mpn').map((field) => field.value),
      ['1N4148'],
    )
    // Images starts under the identity the operator answered for, which never named 1N914.
    const images = (await stages(fixture, lot.id)).find((row) => row.stage === 'images')!
    assert.strictEqual(
      'match' in images.input ? images.input.match?.identity_revision : undefined,
      after.identity_revision,
    )
  })

  test('a turn Match stops holding between its claim and its dispatch is put back unsent', async (t) => {
    const { batch, fixture, batchId, lot } = await identifying(t, REEL)
    const reader = await fakeReader(t, fixture)
    const session = await research(fixture, lot.id)
    await runSessionTurn(batch.deps, session.attemptId, new AbortController().signal)
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'merged',
    ])
    assert.deepEqual(await settleMatch(fixture, reader), ['clear'])
    const images = (await stages(fixture, lot.id)).find((row) => row.stage === 'images')!
    // The lot's identity moves on as Images is claimed, after the claim's own gate passed.
    await fixture.db.pool.query(`
    CREATE FUNCTION identity_moves_on_claim() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
    BEGIN
      IF NEW.session_state = 'running' AND OLD.session_state <> 'running' THEN
        UPDATE public.processing_match SET identity_revision = identity_revision + 1
        WHERE lot_id = '${lot.id}';
      END IF;
      RETURN NEW;
    END $$`)
    await fixture.db.pool.query(
      `CREATE TRIGGER identity_moves AFTER UPDATE ON public.agent_session FOR EACH ROW
     WHEN (NEW.attempt_id = '${images.attemptId}') EXECUTE FUNCTION identity_moves_on_claim()`,
    )
    let dispatched = 0
    const deps = {
      ...batch.deps,
      drivers: { [images.input.profile_id]: async () => void dispatched++ },
    }
    const settled = await runSessionTurn(deps, images.attemptId, new AbortController().signal)
    assert.strictEqual(dispatched, 0)
    assert.strictEqual(settled, 'queued')
    const row = await fixture.db.pool.query<{ session_state: string; turn_count: string }>(
      'SELECT session_state, turn_count FROM agent_session WHERE attempt_id=$1',
      [images.attemptId],
    )
    assert.deepEqual(row.rows[0], { session_state: 'queued', turn_count: '0' })
    assert.ok(batchId)
  })

  test('a turn that started but never ran keeps its acknowledged mode owed', async (t) => {
    const { batch, fixture, batchId, lot } = await identifying(t, UNKNOWN)
    const session = await research(fixture, lot.id)
    const token = await running(fixture, session.attemptId)
    const unresolved = await propose(
      fixture,
      token,
      amendment(session.input, { resolution: 'unresolved', tried: ['Read the label.'] }),
    )
    assert.strictEqual(unresolved.ok, true, JSON.stringify(unresolved))
    await applyPendingIdentityWork(fixture.writer.pool, fixture.config)
    const question = openQuestion(await matchOf(fixture, batchId), lot.id)!
    await fixture.http(`/batches/${batchId}/match/questions/${question.id}/answers`, {
      expected_question_revision: question.revision,
      steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'new_part' } }],
    })
    await acknowledgePage(fixture, token, await readGroupPage(fixture, token))
    await fixture.db.pool.query(
      "UPDATE agent_session SET session_state='queued' WHERE attempt_id=$1",
      [session.attemptId],
    )
    // The provider reports the turn started, then dies before it was sent, as Codex can.
    const deps = {
      ...batch.deps,
      drivers: {
        [session.input.profile_id]: async (turn: SessionTurn) => {
          await turn.onStarted({ providerSessionId: 'thread-1', actualModel: 'model' })
          throw new Error('worker died before turn/start')
        },
      },
    }
    await runSessionTurn(deps, session.attemptId, new AbortController().signal)
    const owed = await fixture.db.pool.query<{ continued: boolean }>(
      'SELECT continued FROM processing_attempt_mode WHERE attempt_id=$1 AND applied',
      [session.attemptId],
    )
    assert.deepEqual(
      owed.rows.map((row) => row.continued),
      [false],
    )
  })

  test('a match note from an earlier identity gives no keys to the next identity’s search', async (t) => {
    const { fixture, batchId, lot } = await identifying(t, REEL)
    const session = await research(fixture, lot.id)
    const token = await running(fixture, session.attemptId)
    const first = await propose(
      fixture,
      token,
      amendment(session.input, { resolution: 'resolved', mpn: '1N4148W', manufacturer: 'Diodes' }),
    )
    assert.strictEqual(first.ok, true, JSON.stringify(first))
    await applyPendingIdentityWork(fixture.writer.pool, fixture.config)
    assert.deepEqual(await settleMatch(fixture, await fakeReader(t, fixture)), ['clear'])
    await acknowledgePage(fixture, token, await readGroupPage(fixture, token))
    // A full-mode note names TK-OLD as a cross-reference; its search finds nothing.
    const noted = await propose(fixture, token, {
      ...amendment(session.input, {}),
      schema_version: 'research/1',
      summary: 'Cross-referenced.',
      match_notes: [
        {
          kind: 'alias',
          text: 'Cross-reference TK-OLD',
          key: { kind: 'cross_reference', value: 'TK-OLD' },
        },
      ],
    })
    assert.strictEqual(noted.ok, true, JSON.stringify(noted))
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'merged',
    ])
    assert.deepEqual(await settleMatch(fixture, await fakeReader(t, fixture)), ['keep'])
    assert.strictEqual(
      (await lotMatch(fixture, batchId, lot.id)).keys.some((key) =>
        JSON.stringify(key).includes('TK-OLD'),
      ),
      true,
    )
    // InvenTree now has a Part found only by TK-OLD, and Research refines the MPN.
    const reader = await fakeReader(t, fixture, {
      parts: [{ pk: 77, name: 'Old diode', ipn: 'DIO-77' }],
      manufacturerParts: [
        {
          pk: 771,
          part: 77,
          mpn: 'TK-OLD',
          manufacturer: 7,
          manufacturer_name: 'Diodes Incorporated',
        },
      ],
    })
    const refined = await propose(
      fixture,
      token,
      amendment(session.input, {
        resolution: 'resolved',
        mpn: '1N4148W-7-F',
        manufacturer: 'Diodes',
      }),
    )
    assert.strictEqual(refined.ok, true, JSON.stringify(refined))
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'merged',
    ])
    const searching = await lotMatch(fixture, batchId, lot.id)
    assert.strictEqual(searching.identity_revision, '3')
    // The new identity is searched by its core alone: the old note's key is gone, and nothing is asked.
    assert.strictEqual(
      searching.keys.some((key) => JSON.stringify(key).includes('TK-OLD')),
      false,
    )
    assert.deepEqual(await settleMatch(fixture, reader), ['clear'])
    assert.strictEqual(openQuestion(await matchOf(fixture, batchId), lot.id), undefined)
  })

  test('two amendments superseded at the same identity revision are each told to their session', async (t) => {
    const { fixture, batchId, lot } = await identifying(t, REEL)
    const session = await research(fixture, lot.id)
    const token = await running(fixture, session.attemptId)
    for (const label of ['First', 'Second']) {
      const published = await propose(
        fixture,
        token,
        amendment(session.input, {
          resolution: 'resolved',
          mpn: '1N4148W-7-F',
          manufacturer: 'Diodes',
        }),
      )
      assert.strictEqual(published.ok, true, JSON.stringify(published))
      await fixture.db.pool.query(
        "INSERT INTO processing_proposal_stale(proposal_id,reason) VALUES ($1,'source_superseded')",
        [published.id],
      )
      // Capture moves on between the two, so the notices carry different brief revisions.
      const before = await snapshot(fixture, batchId)
      const added = await fixture.http(`/batches/${batchId}/edits`, {
        expected_revision: before.revision,
        change: { kind: 'add_part', label },
      })
      assert.strictEqual(added.status, 200, JSON.stringify(added.value))
      assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
        'superseded',
      ])
    }
    const told = changesOf(await inbox(fixture, session.jobId)).filter(
      (change) => change.kind === 'identity',
    )
    assert.strictEqual(told.length, 2)
  })

  test('a lot Match routed to identify stays Research’s through Check again, before Research is claimed', async (t) => {
    // Paused before Match settles, so the claim leaves Research unclaimed, as a paused batch does.
    const { fixture, batchId } = await formedBatch(t, {
      stageInputs: true,
      identify: true,
      note: REEL,
      beforeMatch: (pausing, id) =>
        setBatchPause(pausing.db.pool, pausing.config, id, true).then(() => undefined),
    })
    const lot = (await snapshot(fixture, batchId)).lots.find((item) => item.origin === 'agent')!
    assert.strictEqual((await lotMatch(fixture, batchId, lot.id)).state, 'identifying')
    const claimed = await fixture.db.pool.query(
      `SELECT 1 FROM processing_attempt_lot m JOIN processing_job j ON j.id=m.job_id
     WHERE j.subject_id=$1 AND j.stage='research'`,
      [lot.id],
    )
    assert.strictEqual(claimed.rowCount, 0, 'Research hasn’t been claimed for the lot yet')

    const checked = await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [lot.id] })
    assert.strictEqual(checked.status, 202, JSON.stringify(checked.value))
    const searching = await lotMatch(fixture, batchId, lot.id)
    assert.strictEqual(searching.state, 'searching')

    const owned = await transaction(fixture.db.pool, (client) => researchOwnedLots(client, batchId))
    assert.ok(owned.has(lot.id), 'the identify routing keeps the lot Research’s')
    assert.strictEqual(matchOwningStage(searching, owned), 'research')
  })
})
