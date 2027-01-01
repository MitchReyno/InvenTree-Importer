import { useSystemClock } from '#test/support/clocks.ts'
import { randomUUID } from 'node:crypto'
import { assert, test, type TestContext, describe } from 'vitest'
import type { FieldQuestionsDto, MatchQuestionDto } from '@invimport/contracts'
import { applyPendingIdentityWork } from './identity-work.service.ts'
import { matchGate } from './gate.service.ts'
import { identityHoldsStages } from '#/processing/field-questions.service.ts'
import { validationStanding } from './validation.service.ts'
import { readMatchWork } from './work.service.ts'
import { readAgentSettings, saveAgentSettings } from '#/agents/settings.service.ts'
import { singleProvider } from '#test/support/agent-settings.ts'
import { transaction } from '#/db/database.ts'
import { proposalCurrentnessFacts } from '#/processing/read.service.ts'
import { runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { formedBatch, settleMatch, type Fixture } from '#test/support/lot-pipeline.ts'
import { running } from '#test/support/stage-sessions.ts'
import {
  UNKNOWN,
  fakeReader,
  lotMatch,
  stages,
  research,
  wake,
  readGroupPage,
  acknowledgePage,
  noteSource,
  amendment,
  propose,
  identifying,
} from '#test/support/identify-lots.ts'
import { edit, snapshotOf, matchOf, openQuestion } from '#test/support/batch-routes.ts'
import { REEL } from '#test/support/known-parts.ts'

useSystemClock()

describe('merging what identify mode found', () => {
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
    const relabelled = (await snapshotOf(fixture, batchId)).lots.find((item) => item.id === lot.id)!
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
    return { batch, fixture, batchId, lot, mpnAsked, held, identity: published.id! }
  }

  test('an MPN Research identifies ends Examine’s question about it', async (t) => {
    const { fixture, lot, mpnAsked, held, identity } = await askedForMpn(t)
    const session = await research(fixture, lot.id)
    const token = await running(fixture, session.attemptId)
    // Examine's identity is new to the session, which acknowledges it before it amends it.
    await acknowledgePage(fixture, token, await readGroupPage(fixture, token))
    const input = { ...session.input, pinned_proposal_ids: [identity] }
    const published = await propose(
      fixture,
      token,
      amendment(input, { resolution: 'resolved', mpn: '1N4148', manufacturer: 'Diodes' }),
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
          fixture.config,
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
    const before = await snapshotOf(fixture, batchId)
    const observation = before.evidence_observations.find(
      (item) => item.id === lot.evidence_observation_ids[0],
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
      (await snapshotOf(fixture, batchId)).lots.find((item) => item.id === lot.id)!.label,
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
    const before = await snapshotOf(fixture, batchId)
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
      (await snapshotOf(fixture, batchId)).lots.find((item) => item.id === lot.id)!.label,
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
      identify: true,
      note: `${REEL}; ${UNKNOWN}`,
    })
    const { fixture, batchId } = batch
    const lots = (await snapshotOf(fixture, batchId)).lots.filter((item) => item.origin === 'agent')
    const [a, b] = lots
    // The operator links B to A's draft Part, so they share it.
    const before = await snapshotOf(fixture, batchId)
    const shared = await fixture.http(`/batches/${batchId}/edits`, {
      expected_revision: before.revision,
      change: { kind: 'lot', id: b.id, part_subject_id: a.part_subject_id },
    })
    assert.strictEqual(shared.status, 200, JSON.stringify(shared.value))
    await settleMatch(fixture)
    const partBefore = (await snapshotOf(fixture, batchId)).parts.find(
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
    const after = await snapshotOf(fixture, batchId)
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
    // The held lot's Research stops: it can't publish until its mode arrives.
    const refused = await propose(fixture, token, {
      ...amendment(session.input, {}),
      schema_version: 'research/1',
      summary: 'More research.',
    })
    assert.strictEqual(refused.ok, false)
    assert.strictEqual(refused.error, 'stale')
    // The candidate came from Research's note, whose key stands though its proposal goes stale.
    const asked = openQuestion(await matchOf(fixture, batchId), lot.id)!
    await fixture.db.pool.query(
      "INSERT INTO processing_proposal_stale(proposal_id,reason) VALUES ($1,'source_superseded')",
      [noted.id],
    )
    const answered = await fixture.http(`/batches/${batchId}/match/questions/${asked.id}/answers`, {
      expected_question_revision: asked.revision,
      steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'new_part' } }],
    })
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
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
    const before = await snapshotOf(fixture, batchId)
    const added = await fixture.http(`/batches/${batchId}/edits`, {
      expected_revision: before.revision,
      change: { kind: 'add_part', label: 'Diodes' },
    })
    assert.strictEqual(added.status, 200, JSON.stringify(added.value))
    const withPart = await snapshotOf(fixture, batchId)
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
    // Examine now names a maker for the lot, still with no strong key.
    const [identity] = await batch.identities(lot.id)
    const value = await fixture.db.pool.query<{ value: Record<string, unknown> }>(
      "SELECT convert_from(value_bytes,'UTF8')::jsonb AS value FROM processing_proposal WHERE id=$1",
      [identity.id],
    )
    const lead = await running(fixture, batch.leadAttempt)
    const { sources } = value.rows[0].value as { sources: { kind: string; note_id: string }[] }
    const { note_id } = sources.find((source) => source.kind === 'note')!
    const republished = await propose(fixture, lead, {
      ...value.rows[0].value,
      maker: {
        name: 'Nexperia',
        method: 'text',
        confidence: 'high',
        sources: [{ kind: 'note', note_id }],
      },
    })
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
    const before = await snapshotOf(fixture, batchId)
    const added = await fixture.http(`/batches/${batchId}/edits`, {
      expected_revision: before.revision,
      change: { kind: 'add_part', label: 'Diodes' },
    })
    assert.strictEqual(added.status, 200, JSON.stringify(added.value))
    const withPart = await snapshotOf(fixture, batchId)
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
    const before = await snapshotOf(fixture, batchId)
    await fixture.http(`/batches/${batchId}/edits`, {
      expected_revision: before.revision,
      change: { kind: 'add_part', label: 'Diode' },
    })
    const withPart = await snapshotOf(fixture, batchId)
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
    const linked = await snapshotOf(fixture, batchId)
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
    // Research keeps the lot, but can't amend the operator's identity before it is given it.
    const published = await propose(
      fixture,
      token,
      amendment(session.input, {
        resolution: 'resolved',
        mpn: '1N4148W-7-F',
        manufacturer: 'Diodes Inc.',
      }),
    )
    assert.strictEqual(published.error, 'stale', JSON.stringify(published))
    const membership = await fixture.db.pool.query(
      'SELECT state FROM processing_attempt_lot WHERE attempt_id=$1 AND job_id=$2',
      [session.attemptId, session.jobId],
    )
    assert.strictEqual(membership.rows[0].state, 'active')
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [])
  })

  test('Research asks before naming a closer MPN than one the operator confirmed by a drafted maker', async (t) => {
    const { fixture, batchId, lot } = await identifying(t, REEL)
    const reader = await fakeReader(t, fixture)
    const session = await research(fixture, lot.id)
    const token = await running(fixture, session.attemptId)
    const reads = async (mpn: string) => {
      const said = { resolution: 'resolved' as const, mpn, manufacturer: 'Diodes Inc.' }
      const published = await propose(fixture, token, amendment(session.input, said))
      assert.strictEqual(published.ok, true, JSON.stringify(published))
      return applyPendingIdentityWork(fixture.writer.pool, fixture.config)
    }
    assert.deepEqual(await reads('1N4148'), ['merged'])
    await settleMatch(fixture, reader)
    // The operator confirms the same, by a manufacturer InvenTree doesn't have yet.
    const [category, maker] = [randomUUID(), randomUUID()]
    const { targetId, targetContextId } = fixture.config
    await fixture.db.pool.query(
      `INSERT INTO capture_observation(id,batch_id,target_id,target_context_id,model,pk,label,observed_at,mapping)
       VALUES ($1,$2,$3,$4,'category','81','Diodes',now(),$5)`,
      [category, batchId, targetId, targetContextId, { kind: 'category' }],
    )
    const drafts = [{ draft_id: maker, kind: 'manufacturer', value: { name: 'Diodes Inc.' } }]
    await edit(fixture, batchId, { kind: 'catalogue_draft', op: 'create', drafts })
    await edit(fixture, batchId, {
      kind: 'start_part',
      label: '1N4148',
      lot_ids: [lot.id],
      spec: {
        name: '1N4148',
        category: {
          observation_id: category,
          target_context_id: targetContextId,
          model: 'category',
          pk: '81',
        },
        parameters: [],
        manufacturer: { company: { draft_id: maker, kind: 'manufacturer' }, mpn: '1N4148' },
        supplier: null,
        tags: [],
      },
    })
    assert.strictEqual((await lotMatch(fixture, batchId, lot.id)).identity.kind, 'examine')
    assert.deepEqual(await reads('1N4148W-7-F'), ['question'])
    assert.strictEqual(openQuestion(await matchOf(fixture, batchId), lot.id)?.kind, 'conflict')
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
      const before = await snapshotOf(fixture, batchId)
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
})
