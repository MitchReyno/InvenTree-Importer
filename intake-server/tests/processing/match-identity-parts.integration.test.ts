import { useSystemClock } from '#test/support/clocks.ts'
// Which of a lot's Match identity parts must be current for its stages, its match question and its
// preparation: Examine's identity and Research's amendments, not a research/1 whose match note
// gave search keys.
import { assert, describe, test, type TestContext } from 'vitest'
import type { BatchMatchDto, CaptureSnapshotDto } from '@invimport/contracts'
import { testCleanup } from '@invimport/test-kit'
import { transaction } from '#/db/database.ts'
import { syntheticQuestion } from '#/agents/session/synthetic-turn.ts'
import { inventoryTransport } from '#/inventory/transport.ts'
import { matchReader } from '#/inventory/match-reads.ts'
import { applyPendingIdentityWork } from '#/processing/match/identity-work.service.ts'
import { matchGate } from '#/processing/match/gate.service.ts'
import { matchIdentityCurrent } from '#/processing/match/validation.service.ts'
import { decodeIdentity, readMatch } from '#/processing/match/state.service.ts'
import { currentLotFacts } from '#/processing/stable-identity.service.ts'
import { inventoryFake } from '#test/fixtures/inventory-fake.ts'
import { formedBatch, settleMatch } from '#test/support/lot-pipeline.ts'
import { running } from '#test/support/stage-sessions.ts'
import { citations, edit, inputOf, result, snapshotOf, tools } from '#test/support/stage-outputs.ts'

useSystemClock()

const REEL = 'Reel TK-1N4148 MPN=1N4148W-7-F MAKER=Diodes_Inc. ALIAS=TK-1N4148'
const QUANTITY = ['identity', 'quantity']

/** The key Research's match note adds, and an InvenTree Part only that key finds. */
const NOTED_KEY = '1N914'
const FOUND_BY_NOTE = {
  parts: [{ pk: 914, name: 'Small signal diode', ipn: 'DIO-0914' }],
  manufacturerParts: [
    {
      pk: 9141,
      part: 914,
      mpn: NOTED_KEY,
      manufacturer: 7,
      manufacturer_name: 'Diodes Incorporated',
    },
  ],
}

/** What a Research output relies on beside its note and pinned identity. */
interface Reliance {
  fields?: string[]
  proposals?: string[]
}

/** A lot Research is identifying, with an empty InvenTree unless `seed` fills it. */
async function identifying(t: TestContext) {
  const batch = await formedBatch(t, { stageInputs: true, identify: true, note: REEL })
  const { fixture, batchId } = batch
  const pool = fixture.db.pool
  const fake = await inventoryFake(pool)
  testCleanup(t).after(() => fake.close())
  const binding = { targetId: fixture.config.targetId, contextId: fixture.config.targetContextId }
  const transport = inventoryTransport({
    kind: 'protected-read-only',
    origin: fake.origin,
    ...binding,
    protectedOrigins: [fake.origin],
    credential: 'fake-only',
  })
  const reader = matchReader({
    matchList: (operation, timeoutMs) => transport.matchList(binding, operation, timeoutMs),
    read: (operation) => transport.read(binding, operation),
    targetContextId: fixture.config.targetContextId,
  })
  const session = tools(batch)
  const lotId = (await snapshotOf(fixture, batchId)).lots.find(
    (item: CaptureSnapshotDto['lots'][number]) => item.origin === 'agent',
  )!.id
  const job = (await batch.successors(lotId)).find((row) => row.stage === 'research')!
  const { manifest, digest } = await inputOf(fixture, job.attempt_id)
  const { note } = citations(manifest)
  const researcher = await running(fixture, job.attempt_id)

  const publish = (kind: string, rests: Reliance, values: object) =>
    result(
      session.propose(researcher, {
        proposal: {
          schema_version: kind,
          subject_id: lotId,
          summary: 'What Research found.',
          sources: [note],
          relies_on: {
            fields: rests.fields ?? ['identity'],
            sources: [
              note,
              ...manifest.pinned_proposal_ids.map((id) => ({ kind: 'proposal', proposal_id: id })),
              ...(rests.proposals ?? []).map((id) => ({ kind: 'proposal', proposal_id: id })),
            ],
          },
          ...values,
        },
      }),
    )
  const evidence = { confidence: 'high', sources: [note] }
  const amend = (rests: Reliance = {}) =>
    publish('research-identity/1', rests, {
      resolution: 'resolved',
      mpn: '1N4148W-7-F',
      mpn_evidence: evidence,
      manufacturer: 'Diodes',
      manufacturer_evidence: evidence,
    })
  const research = (rests: Reliance = {}) => publish('research/1', rests, {})
  const noted = (rests: Reliance = {}) =>
    publish('research/1', rests, {
      match_notes: [
        { kind: 'alias', text: 'Cross-reference', key: { kind: 'mpn', value: NOTED_KEY } },
      ],
    })
  const applied = () => applyPendingIdentityWork(fixture.writer.pool, fixture.config)
  const settle = () => settleMatch(fixture, reader)
  /** Merges the output's identity work and settles its search as `step`. */
  const merge = async (stored: { ok: boolean; id?: unknown }, step: string) => {
    assert.strictEqual(stored.ok, true, JSON.stringify(stored))
    assert.deepEqual(await applied(), ['merged'])
    assert.deepEqual(await settle(), [step])
    return String(stored.id)
  }
  const acknowledge = async () => {
    const page = await result(session.read_inbox(researcher, { after_seq: '0' }))
    assert.ok(page.ok && page.read_token, JSON.stringify(page))
    await result(session.read_inbox(researcher, { after_seq: '0', read_token: page.read_token }))
  }
  const row = async () => (await transaction(pool, (client) => readMatch(client, lotId)))!
  const gate = async (stage: 'research' | 'images') => {
    const now = await transaction(pool, (client) => matchGate(client, lotId, stage))
    return now.allowed ? 'allowed' : now.reason
  }
  const staleReason = async (id: string) =>
    (
      await pool.query<{ reason: string }>(
        'SELECT reason FROM processing_proposal_stale WHERE proposal_id=$1',
        [id],
      )
    ).rows[0]?.reason ?? null
  const match = async () => {
    const read = await fixture.http(`/batches/${batchId}/match`)
    assert.strictEqual(read.status, 200, JSON.stringify(read.value))
    return read.value as BatchMatchDto
  }
  return {
    ...{ batch, fixture, batchId, lotId, job, digest, session, researcher, fake },
    ...{ amend, research, noted, merge, settle, acknowledge, gate, staleReason, match },
    /** Whether Match, its read and preparation take the identity's parts as current. */
    identityCurrent: async () => {
      const now = await row()
      return transaction(pool, (client) => matchIdentityCurrent(client, now))
    },
    notes: async () => decodeIdentity(await row()).notes ?? [],
    searchedKeys: async () => {
      const lot = (await match()).lots.find((item) => item.lot_id === lotId)!
      return lot.keys.flatMap((key) => (key.kind === 'mpn' ? [key.mpn] : []))
    },
    setQuantity: (value: string) =>
      edit(fixture, batchId, { kind: 'lot', id: lotId, quantity: { mode: 'set', value } }),
    /** Every change Research's session was sent about these proposals. */
    toldOf: async (id: string) =>
      (
        await pool.query<{ change: { state: string } }>(
          `SELECT c.change FROM agent_session_inbox x
           CROSS JOIN LATERAL jsonb_array_elements(x.payload->'changes') AS c(change)
           WHERE x.session_lineage_id=$1 AND x.kind='revision' AND c.change->>'proposal_id'=$2
           ORDER BY x.seq`,
          [job.job_id, id],
        )
      ).rows.map((item) => item.change.state),
  }
}

/** That lot once Match cleared it on Research's amendment, with Research working in full. */
async function researched(t: TestContext) {
  const lot = await identifying(t)
  const amendment = await lot.merge(await lot.amend(), 'clear')
  await lot.acknowledge()
  return { ...lot, amendment }
}

type Lot = Awaited<ReturnType<typeof researched>>

/** The lot goes on with its note's key, and Research's next output is stored and current. */
async function goesOn(lot: Lot, noted: string) {
  assert.deepEqual([await lot.gate('research'), await lot.gate('images')], ['allowed', 'allowed'])
  assert.strictEqual(await lot.identityCurrent(), true)
  assert.deepEqual(await lot.notes(), [noted])
  // Checking again still searches with the note's key, and keeps the outcome.
  const checked = await lot.fixture.http(`/batches/${lot.batchId}/match/checks`, {
    lot_ids: [lot.lotId],
  })
  assert.strictEqual(checked.status, 202, JSON.stringify(checked.value))
  assert.deepEqual(await lot.settle(), ['keep'])
  assert.include(await lot.searchedKeys(), NOTED_KEY)
  const again = await lot.research()
  assert.strictEqual(again.ok, true, JSON.stringify(again))
  assert.strictEqual(await lot.staleReason(String(again.id)), null)
}

/** Stales the amendment alone, as deleting evidence only it cites does. */
async function staleAmendment(lot: Lot) {
  await lot.fixture.db.pool.query(
    "INSERT INTO processing_proposal_stale(proposal_id,reason) VALUES ($1,'evidence_removed')",
    [lot.amendment],
  )
}

/** Answers the lot's open match question as new Part. */
async function answerNewPart(lot: Lot) {
  const [asked] = (await lot.match()).questions.filter((item) => item.state === 'open')
  return lot.fixture.http(`/batches/${lot.batchId}/match/questions/${asked.id}/answers`, {
    expected_question_revision: asked.revision,
    steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'new_part' } }],
  })
}

describe('match-identity-parts', () => {
  test('a quantity edit stales a noted research/1 and tells its session, and the lot goes on', async (t) => {
    const lot = await researched(t)
    const noted = await lot.merge(await lot.noted({ fields: QUANTITY }), 'keep')
    await lot.setQuantity('480')
    assert.strictEqual(await lot.staleReason(noted), 'operator_correction')
    assert.deepEqual(await lot.toldOf(noted), ['stale'])
    await goesOn(lot, noted)
  })

  test('an answered quantity question stales a noted research/1, and the lot goes on', async (t) => {
    const lot = await researched(t)
    const noted = await lot.merge(await lot.noted({ fields: QUANTITY }), 'keep')
    const question = await result(lot.session.ask(lot.researcher, syntheticQuestion(lot.lotId)))
    assert.strictEqual(question.ok, true, JSON.stringify(question))
    const { fixture, batchId } = lot
    const answered = await fixture.http(`/batches/${batchId}/questions/${question.id}/answers`, {
      schema_version: 'bench-intake-answer/2',
      expected_question_revision: '1',
      expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
      attempt_id: lot.job.attempt_id,
      input_sha256: lot.digest,
      steps: [
        { step_id: 'left', value: { kind: 'number', value: '480', basis: 'counted' } },
        { step_id: 'packing', value: { kind: 'choice', option_id: 'reel' } },
      ],
    })
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    assert.strictEqual(await lot.staleReason(noted), 'answer_received')
    await goesOn(lot, noted)
  })

  test('a match question found by a note is still answered once the noted output is stale', async (t) => {
    const lot = await researched(t)
    await lot.fake.seedMatch(FOUND_BY_NOTE)
    const noted = await lot.merge(await lot.noted({ fields: QUANTITY }), 'question')
    await lot.setQuantity('480')
    assert.strictEqual(await lot.staleReason(noted), 'operator_correction')
    // The question still holds the lot's stages, as any open one does.
    assert.strictEqual(await lot.gate('images'), 'held')
    const answered = await answerNewPart(lot)
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    assert.strictEqual(await lot.gate('images'), 'allowed')
  })

  test('a match question waits while an amendment that didn’t open it is stale, and is answered while it is current', async (t) => {
    for (const stale of [false, true]) {
      const lot = await researched(t)
      await lot.fake.seedMatch(FOUND_BY_NOTE)
      // The note's key opened the question; the amendment was merged before it.
      await lot.merge(await lot.noted(), 'question')
      if (stale) {
        await staleAmendment(lot)
      }
      const answered = await answerNewPart(lot)
      assert.strictEqual(answered.status, stale ? 409 : 200, JSON.stringify(answered.value))
      if (stale) {
        assert.strictEqual((answered.value as { code: string }).code, 'match_waiting')
      }
    }
  })

  test('an amendment can’t rely on the quantity, so a quantity edit leaves it current', async (t) => {
    const lot = await identifying(t)
    const refused = await lot.amend({ fields: QUANTITY })
    assert.strictEqual(refused.ok, false)
    assert.strictEqual(refused.error, 'validation_failed', JSON.stringify(refused))
    assert.include(String(refused.message), 'Remove quantity from relies_on.fields.')
    // Corrected as it says, it merges.
    const amendment = await lot.merge(await lot.amend(), 'clear')
    await lot.setQuantity('480')
    assert.strictEqual(await lot.staleReason(amendment), null)
    assert.strictEqual(await lot.gate('images'), 'allowed')
  })

  test('nothing a lot’s quantity can stale is a source of its amendment', async (t) => {
    const lot = await researched(t)
    const lead = lot.batch.leadAttempt
    const { manifest } = await inputOf(lot.fixture, lead)
    const { note } = citations(manifest)
    const { lots } = await snapshotOf(lot.fixture, lot.batchId)
    const version = lots.find((item) => item.id === lot.lotId)!.observation_set_version
    const set = { kind: 'observation_set', lot_id: lot.lotId, version }
    const published = await result(
      lot.session.propose(await running(lot.fixture, lead), {
        proposal: {
          schema_version: 'examine-facts/1',
          subject_id: lot.lotId,
          summary: 'As examined.',
          sources: [note],
          relies_on: { fields: ['quantity'], sources: [note, set] },
          quantity: {
            value: '500',
            basis: 'Counted.',
            confidence: 'high',
            sources: [{ kind: 'note', note_id: note.note_id }],
          },
        },
      }),
    )
    assert.strictEqual(published.ok, true, JSON.stringify(published))
    const facts = await transaction(lot.fixture.db.pool, (client) =>
      currentLotFacts(client, lot.batchId, lot.lotId),
    )
    const onFacts = await lot.amend({ proposals: [facts!] })
    assert.strictEqual(onFacts.error, 'source_not_delivered', JSON.stringify(onFacts))
    const own = await lot.research({ fields: QUANTITY })
    assert.strictEqual(own.ok, true, JSON.stringify(own))
    const onResearch = await lot.amend({ proposals: [String(own.id)] })
    assert.strictEqual(onResearch.error, 'validation_failed', JSON.stringify(onResearch))
  })

  test('a stale amendment still holds the lot, and Check again doesn’t release it', async (t) => {
    const lot = await researched(t)
    await staleAmendment(lot)
    assert.deepEqual([await lot.gate('research'), await lot.gate('images')], ['held', 'held'])
    assert.strictEqual(await lot.identityCurrent(), false)
    const checked = await lot.fixture.http(`/batches/${lot.batchId}/match/checks`, {
      lot_ids: [lot.lotId],
    })
    assert.strictEqual(checked.status, 202, JSON.stringify(checked.value))
    assert.deepEqual(await lot.settle(), ['keep'])
    assert.strictEqual(await lot.gate('images'), 'held')
  })
})
