import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test, type TestContext } from 'vitest'
import type { BatchMatchDto, CaptureSnapshotDto, EvidenceReadingsDto } from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { syntheticQuestion } from '#/agents/session/synthetic-turn.ts'
import { applyPendingIdentityWork } from './identity-work.service.ts'
import { matchGate } from './gate.service.ts'
import { runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { matchIdentityCurrent } from './validation.service.ts'
import { decodeIdentity, readMatch } from './state.service.ts'
import { currentLotFacts } from '#/processing/stable-identity.service.ts'
import { fakeMatchReader } from '#test/support/match-reader.ts'
import { formedBatch, settleMatch } from '#test/support/lot-pipeline.ts'
import { reliedNow } from '#test/support/relied-values.ts'
import { running, inputOf, lotInputOf } from '#test/support/stage-sessions.ts'
import { citations, result, revisions, tools } from '#test/support/stage-outputs.ts'
import { snapshotOf, edit } from '#test/support/batch-routes.ts'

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

/** An InvenTree Part the lot's own identity finds. */
const FOUND_BY_OWN_KEY = {
  parts: [{ pk: 415, name: 'Switching diode', ipn: 'DIO-0415' }],
  manufacturerParts: [
    { ...FOUND_BY_NOTE.manufacturerParts[0], pk: 4151, part: 415, mpn: '1N4148W-7-F' },
  ],
}

/** What a Research output relies on beside its note and pinned identity. */
interface Reliance {
  fields?: string[]
  proposals?: string[]
  /** The lot's observation, as Capture has it now. */
  observation?: boolean
}

/** A lot Research is identifying, with an empty InvenTree unless `seed` fills it. */
async function identifying(t: TestContext) {
  const batch = await formedBatch(t, { identify: true, note: REEL })
  const { fixture, batchId } = batch
  const pool = fixture.db.pool
  const { fake, reader } = await fakeMatchReader(t, fixture)
  const session = tools(batch)
  const lotId = (await snapshotOf(fixture, batchId)).lots.find(
    (item: CaptureSnapshotDto['lots'][number]) => item.origin === 'agent',
  )!.id
  const job = (await batch.successors(lotId)).find((row) => row.stage === 'research')!
  const { manifest, digest } = await inputOf(fixture, job.attempt_id)
  const { note } = citations(manifest)
  const researcher = await running(fixture, job.attempt_id)

  const lotNow = async () => {
    const snapshot = await snapshotOf(fixture, batchId)
    const lot = snapshot.lots.find((item) => item.id === lotId)!
    const observation = snapshot.evidence_observations!.find(
      (item) => item.id === lot.evidence_observation_ids![0],
    )!
    const cited = {
      kind: 'evidence_observation',
      evidence_observation_id: observation.id,
      revision: observation.revision,
    }
    return { lot, observation, cited }
  }
  const publish = async (kind: string, rests: Reliance, said: object) => {
    const { cited } = await lotNow()
    // A research/1 that relies on the quantity names the value it used.
    const counted = kind === 'research/1' && rests.fields?.includes('quantity')
    const values = counted ? [await reliedNow(batch, lotId, 'quantity')] : undefined
    return result(
      session.propose(researcher, {
        proposal: {
          schema_version: kind,
          subject_id: lotId,
          summary: 'What Research found.',
          sources: [note],
          relies_on: {
            fields: rests.fields ?? ['identity'],
            ...(values ? { values } : {}),
            sources: [
              note,
              ...manifest.pinned_proposal_ids.map((id) => ({ kind: 'proposal', proposal_id: id })),
              ...(rests.proposals ?? []).map((id) => ({ kind: 'proposal', proposal_id: id })),
              ...(rests.observation ? [cited] : []),
            ],
          },
          ...said,
        },
      }),
    )
  }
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
  const noted = (rests: Reliance = {}, names: readonly string[] = [NOTED_KEY]) =>
    publish('research/1', rests, {
      match_notes: names.map((value) => ({
        kind: 'alias',
        text: 'Cross-reference',
        key: { kind: 'mpn', value },
      })),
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
    applied,
    searches: async () => (await row()).searchGeneration,
    searchedKeys: async () => {
      const lot = (await match()).lots.find((item) => item.lot_id === lotId)!
      return lot.keys.flatMap((key) => (key.kind === 'mpn' ? [key.mpn] : []))
    },
    setQuantity: (value: string) =>
      edit(fixture, batchId, { kind: 'lot', id: lotId, quantity: { mode: 'set', value } }),
    /** The operator's correction of the lot's observation. */
    correct: async (values: { visible_count?: number; readings?: EvidenceReadingsDto }) => {
      const { observation } = await lotNow()
      await edit(fixture, batchId, {
        kind: 'observation',
        observation_id: observation.id,
        evidence_version_id: observation.evidence_version_id,
        page: observation.page,
        region: observation.region,
        ...values,
      })
    },
    /** The lead counts the lot from its observation as it is now. */
    publishFacts: async (value: string) => {
      const { lot, cited } = await lotNow()
      const { note: read } = citations((await inputOf(fixture, batch.leadAttempt)).manifest)
      const set = { kind: 'observation_set', lot_id: lotId, version: lot.observation_set_version }
      const lead = await running(fixture, batch.leadAttempt)
      // A count is refused until the lead has read what changed.
      await result(session.read_batch(lead, {}))
      const published = await result(
        session.propose(lead, {
          proposal: {
            schema_version: 'examine-facts/1',
            subject_id: lotId,
            summary: 'As examined.',
            sources: [read],
            relies_on: { fields: ['quantity'], sources: [read, set, cited] },
            quantity: {
              value,
              basis: 'Counted.',
              confidence: 'high',
              sources: [
                {
                  kind: 'evidence_observation',
                  evidence_observation_id: cited.evidence_observation_id,
                },
              ],
            },
          },
        }),
      )
      assert.strictEqual(published.ok, true, JSON.stringify(published))
      return String(published.id)
    },
    /** The lead names the lot again, from its observation as it is now. */
    publishIdentity: async (mpn?: string) => {
      const { lot, observation, cited } = await lotNow()
      const { note: read } = citations((await inputOf(fixture, batch.leadAttempt)).manifest)
      const set = { kind: 'observation_set', lot_id: lotId, version: lot.observation_set_version }
      const published = await result(
        session.propose(await running(fixture, batch.leadAttempt), {
          proposal: {
            schema_version: 'examine-identity/2',
            subject_id: lotId,
            summary: 'As examined.',
            sources: [read],
            relies_on: { fields: ['identity'], sources: [read, set, cited] },
            markings: [{ observation_id: observation.id, text: ['TK-1N4148'] }],
            candidates: mpn
              ? [
                  {
                    mpn,
                    manufacturer: 'Diodes',
                    confidence: 'high',
                    sources: [{ kind: 'note', note_id: read.note_id }],
                  },
                ]
              : [],
          },
        }),
      )
      assert.strictEqual(published.ok, true, JSON.stringify(published))
    },
    /** The fields and reason of every revision a session was sent. */
    told: async (jobId: string) =>
      (await revisions(fixture, jobId)).map(({ fields, reason }) => ({ fields, reason })),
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
  await checkAgain(lot, 'keep')
  assert.include(await lot.searchedKeys(), NOTED_KEY)
  const again = await lot.research()
  assert.strictEqual(again.ok, true, JSON.stringify(again))
  assert.strictEqual(await lot.staleReason(String(again.id)), null)
}

const COUNT_TO_LEAD = {
  fields: ['quantity'],
  reason:
    'The operator corrected an observation’s count (or same-item mark), which doesn’t change what its lot is; publish the lot’s facts again.',
}

const COUNT_TO_RESEARCH = {
  fields: ['quantity'],
  reason:
    'The operator corrected an observation’s count (or same-item mark) that this lot’s work relied on; revise what relied on it.',
}

/** Stales the amendment alone, as deleting evidence only it cites does. */
async function staleAmendment(lot: Lot) {
  await lot.fixture.db.pool.query(
    "INSERT INTO processing_proposal_stale(proposal_id,reason) VALUES ($1,'evidence_removed')",
    [lot.amendment],
  )
}

const openQuestions = async (lot: Lot) =>
  (await lot.match()).questions.filter((item) => item.state === 'open')

/** Answers the lot's open match question. */
async function answer(lot: Lot, option: string) {
  const [asked] = await openQuestions(lot)
  return lot.fixture.http(`/batches/${lot.batchId}/match/questions/${asked.id}/answers`, {
    expected_question_revision: asked.revision,
    steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: option } }],
  })
}

const answerNewPart = (lot: Lot) => answer(lot, 'new_part')

async function checkAgain(lot: Lot, step: string) {
  const checked = await lot.fixture.http(`/batches/${lot.batchId}/match/checks`, {
    lot_ids: [lot.lotId],
  })
  assert.strictEqual(checked.status, 202, JSON.stringify(checked.value))
  assert.deepEqual(await lot.settle(), [step])
}

/** Decides the lot's question again, from the latest settled search. */
async function decideAgain(lot: Lot, option: string) {
  const reopened = await lot.fixture.http(
    `/batches/${lot.batchId}/match/lots/${lot.lotId}/question`,
    {},
  )
  assert.strictEqual(reopened.status, 200, JSON.stringify(reopened.value))
  const answered = await answer(lot, option)
  assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
}

/** Every stage the decision runs is claimed by the worker and starts its turn. */
async function runs(lot: Lot, stages: Record<string, string>) {
  assert.deepEqual(await openQuestions(lot), [])
  const work = await lot.batch.successors(lot.lotId)
  for (const [stage, mode] of Object.entries(stages)) {
    assert.strictEqual(await lot.gate(stage as 'research' | 'images'), 'allowed', stage)
    const row = work.find((item) => item.stage === stage)!
    assert.strictEqual(row.attempt_state, 'queued', stage)
    const { manifest } = await lotInputOf(lot.fixture, row.attempt_id)
    assert.strictEqual(manifest.match?.mode.mode, mode)
    const turn = await runSessionTurn(lot.batch.deps, row.attempt_id, new AbortController().signal)
    assert.notInclude(['cancelled', 'queued'], turn, stage)
  }
}

// Which of a lot's Match identity parts must be current for its stages, its match question and its
// preparation: Examine's identity and Research's amendments, not a research/1 whose match note
// gave search keys.
describe('identity work beside stale outputs', () => {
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

  const DECISIONS = [
    ['add_stock_1', { images: 'stock' }],
    ['fill_gaps_1', { research: 'gaps', images: 'stock' }],
  ] as const

  test('an identity saying the same after a note’s Part was accepted keeps the note and the decision, and another drops both', async (t) => {
    const lot = await researched(t)
    await lot.fake.seedMatch(FOUND_BY_NOTE)
    const noted = await lot.merge(await lot.noted(), 'question')
    assert.strictEqual((await answer(lot, 'add_stock_1')).status, 200)
    const revision = async () =>
      (await lot.match()).lots.find((item) => item.lot_id === lot.lotId)!.identity_revision
    const before = await revision()

    // What Research amended the lot's identity to say.
    await lot.publishIdentity('1N4148W-7-F')
    assert.deepEqual(await lot.settle(), ['keep'])
    assert.strictEqual(await revision(), before)
    assert.deepEqual(await lot.notes(), [noted])
    assert.include(await lot.searchedKeys(), NOTED_KEY)
    assert.deepEqual(await openQuestions(lot), [])

    await lot.publishIdentity('1N4148WS')
    await lot.settle()
    assert.strictEqual(await revision(), String(BigInt(before!) + 1n))
    assert.deepEqual(await lot.notes(), [])
    assert.notInclude(await lot.searchedKeys(), NOTED_KEY)
  })

  for (const [option, stages] of DECISIONS) {
    test(`${option} on the Part a match note found runs the lot’s stages, and checking again keeps it`, async (t) => {
      const lot = await researched(t)
      await lot.fake.seedMatch(FOUND_BY_NOTE)
      const noted = await lot.merge(await lot.noted(), 'question')
      const answered = await answer(lot, option)
      assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
      await runs(lot, stages)
      await checkAgain(lot, 'keep')
      assert.deepEqual(await lot.notes(), [noted])
      assert.include(await lot.searchedKeys(), NOTED_KEY)
      assert.strictEqual(await lot.gate('images'), 'allowed')
      assert.deepEqual(await openQuestions(lot), [])
    })

    test(`${option} on the lot’s own match runs its stages though an earlier note found nothing`, async (t) => {
      const lot = await researched(t)
      const noted = await lot.merge(await lot.noted(), 'keep')
      await lot.fake.seedMatch(FOUND_BY_OWN_KEY)
      await checkAgain(lot, 'question')
      const answered = await answer(lot, option)
      assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
      await runs(lot, stages)
      await checkAgain(lot, 'keep')
      assert.deepEqual(await lot.notes(), [noted])
      assert.strictEqual(await lot.gate('images'), 'allowed')
    })
  }

  test('deciding again from an accepted Part to New Part, and back, runs the stages each time', async (t) => {
    const lot = await researched(t)
    await lot.fake.seedMatch(FOUND_BY_NOTE)
    await lot.merge(await lot.noted(), 'question')
    assert.strictEqual((await answer(lot, 'add_stock_1')).status, 200)
    await decideAgain(lot, 'new_part')
    assert.deepEqual([await lot.gate('research'), await lot.gate('images')], ['allowed', 'allowed'])
    await decideAgain(lot, 'fill_gaps_1')
    await runs(lot, { research: 'gaps', images: 'stock' })
  })

  test('after the operator unlinks an accepted Part the lot waits, and its next search leaves the note out', async (t) => {
    const lot = await researched(t)
    await lot.fake.seedMatch(FOUND_BY_NOTE)
    await lot.merge(await lot.noted(), 'question')
    assert.strictEqual((await answer(lot, 'add_stock_1')).status, 200)
    await edit(lot.fixture, lot.batchId, { kind: 'lot', id: lot.lotId, part_subject_id: null })
    assert.strictEqual(await lot.gate('images'), 'held')
    await lot.publishIdentity()
    await lot.settle()
    assert.deepEqual(await lot.notes(), [])
    assert.notInclude(await lot.searchedKeys(), NOTED_KEY)
  })

  test('a note still waiting to be merged when the operator accepts a Part is superseded, and the lot goes on', async (t) => {
    const lot = await researched(t)
    const waiting = await lot.noted()
    assert.strictEqual(waiting.ok, true, JSON.stringify(waiting))
    await lot.fake.seedMatch(FOUND_BY_OWN_KEY)
    await checkAgain(lot, 'question')
    assert.strictEqual((await answer(lot, 'fill_gaps_1')).status, 200)
    assert.deepEqual(await applyPendingIdentityWork(lot.fixture.writer.pool, lot.fixture.config), [
      'superseded',
    ])
    assert.deepEqual(await lot.notes(), [])
    await runs(lot, { research: 'gaps', images: 'stock' })
  })

  test('a republish keeps a name it leaves out, searches the new one, and asks nothing already declined', async (t) => {
    const lot = await researched(t)
    await lot.fake.seedMatch(FOUND_BY_NOTE)
    const first = await lot.merge(await lot.noted(), 'question')
    assert.strictEqual((await answerNewPart(lot)).status, 200)
    await lot.acknowledge()
    const second = await lot.merge(await lot.noted({}, ['1N4448']), 'keep')
    assert.deepEqual(await lot.notes(), [first, second])
    assert.includeMembers(await lot.searchedKeys(), [NOTED_KEY, '1N4448'])
    assert.deepEqual(await openQuestions(lot), [])
    assert.deepEqual([await lot.gate('research'), await lot.gate('images')], ['allowed', 'allowed'])
  })

  test('a republish with names the lot already has searches nothing, and the next publish is accepted', async (t) => {
    const lot = await researched(t)
    const first = await lot.merge(await lot.noted({}, [NOTED_KEY, '1N4448']), 'keep')
    const searches = await lot.searches()
    // Spelled another way, a name is still the same key; the lot's own part number is one it has.
    for (const names of [[NOTED_KEY, '1N4448'], ['1n4448'], ['1N4148W-7-F']]) {
      const again = await lot.noted({}, names)
      assert.strictEqual(again.ok, true, JSON.stringify(again))
      assert.deepEqual(await lot.applied(), [])
      assert.strictEqual(await lot.staleReason(String(again.id)), null)
      assert.strictEqual(await lot.gate('research'), 'allowed')
    }
    assert.strictEqual(await lot.searches(), searches)
    assert.deepEqual(await lot.notes(), [first])
  })

  test('a republished new name that finds another Part asks about it', async (t) => {
    const lot = await researched(t)
    await lot.merge(await lot.noted({}, ['1N4448']), 'keep')
    await lot.fake.seedMatch(FOUND_BY_NOTE)
    await lot.merge(await lot.noted(), 'question')
    assert.lengthOf(await openQuestions(lot), 1)
  })

  const STALED_BEFORE_MERGE = [
    ['a quantity edit', { fields: ['identity', 'quantity'] }, (lot) => lot.setQuantity('480')],
    ['a count correction', { observation: true }, (lot) => lot.correct({ visible_count: 2 })],
  ] satisfies [string, Reliance, (lot: Lot) => Promise<unknown>][]

  for (const [what, rests, stale] of STALED_BEFORE_MERGE) {
    test(`a note waiting to be merged when ${what} stales its output still gives its key`, async (t) => {
      const lot = await researched(t)
      const waiting = await lot.noted(rests)
      await stale(lot)
      const noted = String(waiting.id)
      assert.strictEqual(await lot.staleReason(noted), 'operator_correction')
      await lot.merge(waiting, 'keep')
      await goesOn(lot, noted)
    })
  }

  // A noted output can cite the observation itself, or rest on one of Research's that does.
  for (const through of ['its own source', 'an earlier output'] as const) {
    test(`a count correction stales a noted research/1 citing the observation through ${through}, and the lot goes on`, async (t) => {
      const lot = await researched(t)
      let rests: Reliance = { observation: true }
      if (through === 'an earlier output') {
        const earlier = await lot.research(rests)
        assert.strictEqual(earlier.ok, true, JSON.stringify(earlier))
        rests = { proposals: [String(earlier.id)] }
      }
      const noted = await lot.merge(await lot.noted(rests), 'keep')
      const before = (await lot.told(lot.job.job_id)).length
      await lot.correct({ visible_count: 12 })
      assert.strictEqual(await lot.staleReason(noted), 'operator_correction')
      assert.deepEqual(await lot.toldOf(noted), ['stale'])
      assert.deepEqual((await lot.told(lot.job.job_id)).slice(before), [COUNT_TO_RESEARCH])
      assert.strictEqual(await lot.staleReason(lot.amendment), null)
      await goesOn(lot, noted)
    })
  }

  test('a count correction leaves a noted research/1 that only names the quantity, and so do facts that repeat it', async (t) => {
    const lot = await researched(t)
    await lot.publishFacts('12')
    const noted = await lot.merge(await lot.noted({ fields: QUANTITY }), 'keep')
    await lot.correct({ visible_count: 12 })
    await lot.publishFacts('12')
    assert.strictEqual(await lot.staleReason(noted), null)
    assert.deepEqual(await lot.toldOf(noted), [])
    await goesOn(lot, noted)
  })

  test('a count correction leaves an amendment citing the observation, before and after its merge, and a reading doesn’t', async (t) => {
    const lot = await identifying(t)
    const stored = await lot.amend({ observation: true })
    // Before the writer merges it: the count supersedes nothing.
    await lot.correct({ visible_count: 11 })
    const amendment = await lot.merge(stored, 'clear')
    await lot.acknowledge()
    const before = await lot.told(lot.job.job_id)
    const toLead = (await lot.told(lot.batch.leadJob)).length
    await lot.correct({ visible_count: 12 })
    assert.strictEqual(await lot.staleReason(amendment), null)
    assert.strictEqual(await lot.identityCurrent(), true)
    assert.strictEqual(await lot.gate('images'), 'allowed')
    // Only the lead is told: nothing of Research's went stale.
    assert.deepEqual(await lot.told(lot.job.job_id), before)
    assert.deepEqual((await lot.told(lot.batch.leadJob)).slice(toLead), [COUNT_TO_LEAD])

    await lot.correct({ readings: { markings: ['TK-9999'] } })
    assert.strictEqual(await lot.staleReason(amendment), 'operator_correction')
    assert.strictEqual(await lot.gate('images'), 'held')
  })

  test('nothing a lot’s quantity can stale is a source of its amendment', async (t) => {
    const lot = await researched(t)
    await lot.publishFacts('500')
    const facts = await transaction(lot.fixture.db.pool, (client) =>
      currentLotFacts(client, lot.batchId, lot.lotId),
    )
    const onFacts = await lot.amend({ proposals: [facts!] })
    assert.strictEqual(onFacts.error, 'validation_failed', JSON.stringify(onFacts))
    assert.deepEqual(
      onFacts.issues?.map(({ rule }) => rule),
      ['facts_cited'],
    )
    const own = await lot.research({ fields: QUANTITY })
    assert.strictEqual(own.ok, true, JSON.stringify(own))
    const onResearch = await lot.amend({ proposals: [String(own.id)] })
    assert.strictEqual(onResearch.error, 'validation_failed', JSON.stringify(onResearch))
  })

  test('Examine’s identity published again as it was drops a stale amendment, and only then', async (t) => {
    const lot = await researched(t)
    const again = async () => {
      const [identity] = (await lot.batch.identities(lot.lotId)).slice(-1)
      const stored = await lot.fixture.db.pool.query<{ value: object }>(
        "SELECT convert_from(value_bytes,'UTF8')::jsonb AS value FROM processing_proposal WHERE id=$1",
        [identity.id],
      )
      const lead = await running(lot.fixture, lot.batch.leadAttempt)
      const published = await result(lot.session.propose(lead, { proposal: stored.rows[0].value }))
      assert.strictEqual(published.ok, true, JSON.stringify(published))
      return { unchanged: published.unchanged, same: published.id === identity.id }
    }
    assert.deepEqual(await again(), { unchanged: true, same: true })
    assert.strictEqual(await lot.gate('images'), 'allowed')

    await staleAmendment(lot)
    assert.strictEqual(await lot.gate('images'), 'held')
    assert.deepEqual(await again(), { unchanged: undefined, same: false })
    assert.strictEqual(await lot.identityCurrent(), true)
  })

  test('a stale amendment still holds the lot, and Check again doesn’t release it', async (t) => {
    const lot = await researched(t)
    await staleAmendment(lot)
    assert.deepEqual([await lot.gate('research'), await lot.gate('images')], ['held', 'held'])
    assert.strictEqual(await lot.identityCurrent(), false)
    await checkAgain(lot, 'keep')
    assert.strictEqual(await lot.gate('images'), 'held')
  })
})
