import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import type { SessionHistoryDto } from '@invimport/contracts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { running } from '#test/support/stage-sessions.ts'
import { transaction } from '#/db/database.ts'
import { recordsReader } from '#/records/reader.service.ts'
import { syntheticQuestion } from '#/agents/session/synthetic-turn.ts'
import { proposalCurrentnessFacts } from '#/processing/read.service.ts'
import { readMatch } from '#/processing/match/state.service.ts'
import { currentLotFacts, stableIdentityOf } from '#/processing/stable-identity.service.ts'
import {
  citations,
  edit,
  inputOf,
  result,
  revisions,
  snapshotOf,
  stageJob,
  tools,
} from '#test/support/stage-outputs.ts'

useSystemClock()

type Batch = Awaited<ReturnType<typeof formedBatch>>

/** The LED lot the formed batch's lead counted at 500, with what its facts can rely on. */
async function ledLot(batch: Batch) {
  const { fixture, batchId, leadAttempt } = batch
  const lot = await batch.lot('led 0603 red')
  const snapshot = await snapshotOf(fixture, batchId)
  const observation = snapshot.evidence_observations!.find(
    (item) => item.id === lot.evidence_observation_ids![0],
  )!
  const { note } = citations((await inputOf(fixture, leadAttempt)).manifest)
  const reading = { kind: 'evidence_observation', evidence_observation_id: observation.id }
  return {
    lot,
    observation,
    note,
    reading,
    relied: { ...reading, revision: observation.revision },
    set: { kind: 'observation_set', lot_id: lot.id, version: lot.observation_set_version! },
  }
}

type Led = Awaited<ReturnType<typeof ledLot>>

function facts(led: Led, values: Record<string, unknown>, sources: object[] = []) {
  return {
    proposal: {
      schema_version: 'examine-facts/1',
      subject_id: led.lot.id,
      summary: 'Red LEDs on a reel.',
      sources: [led.note],
      relies_on: { fields: ['quantity'], sources: [led.note, led.set, led.relied, ...sources] },
      ...values,
    },
  }
}

const counted = (led: Led, value = '500') => ({
  value,
  basis: 'Printed on the reel.',
  confidence: 'high',
  sources: [led.reading],
})

async function currentness(batch: Batch, ids: string[]) {
  return transaction(batch.fixture.db.pool, (client) =>
    proposalCurrentnessFacts(client, batch.batchId, ids),
  )
}

async function staleReason(batch: Batch, id: string) {
  return (await currentness(batch, [id])).get(id)?.stale ?? null
}

async function matchGeneration(batch: Batch, lotId: string) {
  return transaction(batch.fixture.db.pool, async (client) => {
    const row = await readMatch(client, lotId)
    return String(row?.searchGeneration)
  })
}

async function lotIdentity(batch: Batch, lotId: string) {
  const [id] = await transaction(batch.fixture.db.pool, (client) =>
    stableIdentityOf(client, batch.batchId, lotId),
  )
  assert.ok(id, 'the lot has a stable identity')
  return id
}

async function lotFacts(batch: Batch, lotId: string) {
  return transaction(batch.fixture.db.pool, (client) =>
    currentLotFacts(client, batch.batchId, lotId),
  )
}

// A lot's facts record beside its identity: supersession, reliance rules and its readers.
describe('publishing Examine’s facts', () => {
  test('new facts supersede the lot’s earlier record and keep the estimate when the count holds', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const session = tools(batch)
    const lead = await running(batch.fixture, batch.leadAttempt)
    const led = await ledLot(batch)
    const identity = await lotIdentity(batch, led.lot.id)
    const generation = await matchGeneration(batch, led.lot.id)
    const dated = (code: string) =>
      facts(led, {
        quantity: counted(led),
        date_code: { value: code, confidence: 'medium', sources: [led.reading] },
      })

    const first = await result(session.propose(lead, dated('2341')))
    assert.strictEqual(first.ok, true, JSON.stringify(first))
    const second = await result(session.propose(lead, dated('2407')))
    assert.strictEqual(second.ok, true, JSON.stringify(second))

    assert.strictEqual(await lotFacts(batch, led.lot.id), second.id)
    assert.strictEqual(await staleReason(batch, String(first.id)), 'source_superseded')
    assert.strictEqual(await staleReason(batch, String(second.id)), null)
    const lot = (await snapshotOf(batch.fixture, batch.batchId)).lots.find(
      (item) => item.id === led.lot.id,
    )!
    assert.strictEqual(lot.estimated_quantity, '500')
    // Facts leave the identity and Match alone.
    assert.strictEqual(await staleReason(batch, identity), null)
    assert.strictEqual(await matchGeneration(batch, led.lot.id), generation)
  })

  test('a quantity no longer determined withdraws the estimate in Review', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const session = tools(batch)
    const lead = await running(batch.fixture, batch.leadAttempt)
    const led = await ledLot(batch)
    const why = 'The reel label is torn across the count.'
    const unknown = await result(
      session.propose(
        lead,
        facts(led, {
          quantity: {
            determined: false,
            why,
            question: { prompt: 'How many LEDs are on the reel?', free_text: true },
          },
        }),
      ),
    )
    assert.strictEqual(unknown.ok, true, JSON.stringify(unknown))

    const { fixture } = batch
    const records = await recordsReader(
      fixture.api.pool,
      {
        actorId: fixture.config.actorId,
        targetId: fixture.config.targetId,
        targetContextId: fixture.config.targetContextId,
      },
      fixture.config,
      false,
    )(batch.batchId)
    const stock = records.records.find((record) => record.key === `stock_item:${led.lot.id}`)!
    const quantity = stock.fields.find((field) => field.name === 'quantity')!
    assert.deepEqual(quantity.origin, {
      kind: 'undetermined',
      step: 'examine',
      proposal_id: String(unknown.id),
      why,
    })
    // Nothing proposes a quantity for the operator to accept.
    assert.deepEqual(
      (stock.proposed_values ?? []).filter((value) => value.field === 'quantity'),
      [],
    )
  })

  test('moving an observation out of the lot stales its facts and tells the lead', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const session = tools(batch)
    const lead = await running(batch.fixture, batch.leadAttempt)
    const led = await ledLot(batch)
    const published = await result(session.propose(lead, facts(led, { quantity: counted(led) })))
    assert.strictEqual(published.ok, true, JSON.stringify(published))
    const crystal = await batch.lot('16 mhz crystal')
    const told = (await revisions(batch.fixture, batch.leadJob)).length

    await edit(batch.fixture, batch.batchId, {
      kind: 'observation_move',
      observation_id: led.observation.id,
      lot_id: crystal.id,
    })

    assert.notStrictEqual(await staleReason(batch, String(published.id)), null)
    const changes = (await revisions(batch.fixture, batch.leadJob))
      .slice(told)
      .flatMap((item) => item.changes ?? [])
    assert.ok(changes.length > 0, 'the lead is told of the regroup')
    // Publishing again on the set the lead read is refused as stale.
    const again = await result(session.propose(lead, facts(led, { quantity: counted(led, '400') })))
    assert.strictEqual(again.error, 'stale', JSON.stringify(again))
    assert.strictEqual(await lotFacts(batch, led.lot.id), undefined)
  })

  test('an observation moved into the lot stales its facts, and the lead is told to publish facts', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const session = tools(batch)
    const lead = await running(batch.fixture, batch.leadAttempt)
    const led = await ledLot(batch)
    const published = await result(session.propose(lead, facts(led, { quantity: counted(led) })))
    assert.strictEqual(published.ok, true, JSON.stringify(published))
    const crystal = await batch.lot('16 mhz crystal')
    const told = (await revisions(batch.fixture, batch.leadJob)).length

    await edit(batch.fixture, batch.batchId, {
      kind: 'observation_move',
      observation_id: crystal.evidence_observation_ids![0],
      lot_id: led.lot.id,
    })

    assert.strictEqual(await staleReason(batch, String(published.id)), 'lot_regrouped')
    const notices = (await revisions(batch.fixture, batch.leadJob)).slice(told)
    const notice = notices.find((item) =>
      item.changes.some(
        (change) => change.kind === 'proposal' && change.proposal_id === published.id,
      ),
    )
    assert.ok(notice, JSON.stringify(notices))
    assert.deepEqual(notice.fields, ['quantity'])
    assert.match(notice.reason, /publish its facts again/u)
  })

  test('facts and identities refuse to rely on each other, or on another lot’s observation', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const session = tools(batch)
    const lead = await running(batch.fixture, batch.leadAttempt)
    const led = await ledLot(batch)
    const published = await result(session.propose(lead, facts(led, { quantity: counted(led) })))
    assert.strictEqual(published.ok, true, JSON.stringify(published))
    const pathsOf = (refused: { issues?: { path: string }[] }) =>
      (refused.issues ?? []).map((issue) => issue.path)

    // An identity naming the lot's facts among its sources.
    const onFacts = await result(
      session.propose(lead, {
        proposal: {
          schema_version: 'examine-identity/2',
          subject_id: led.lot.id,
          summary: 'Red LEDs, as counted.',
          sources: [led.note],
          relies_on: {
            fields: ['identity'],
            sources: [led.note, led.set, { kind: 'proposal', proposal_id: published.id }],
          },
          markings: [{ observation_id: led.observation.id, text: ['LED 0603 red'] }],
          candidates: [],
        },
      }),
    )
    assert.strictEqual(onFacts.error, 'validation_failed', JSON.stringify(onFacts))
    assert.deepEqual(pathsOf(onFacts), ['/proposal/relies_on/sources/2'])

    // A date code naming an observation the record does not rely on, then with it listed.
    const unlisted = facts(led, {
      quantity: counted(led),
      date_code: { value: '2341', confidence: 'medium', sources: [led.reading] },
    })
    unlisted.proposal.relies_on.sources = [led.note, led.set]
    const refused = await result(session.propose(lead, unlisted))
    assert.strictEqual(refused.error, 'validation_failed', JSON.stringify(refused))
    assert.deepEqual(pathsOf(refused), ['/proposal/quantity/sources/0'])
    const listed = await result(
      session.propose(
        lead,
        facts(led, {
          quantity: counted(led),
          date_code: { value: '2341', confidence: 'medium', sources: [led.reading] },
        }),
      ),
    )
    assert.strictEqual(listed.ok, true, JSON.stringify(listed))

    // Lot A's facts relying on lot B's observation.
    const crystal = await batch.lot('16 mhz crystal')
    const theirs = (await snapshotOf(batch.fixture, batch.batchId)).evidence_observations!.find(
      (item) => item.id === crystal.evidence_observation_ids![0],
    )!
    const foreign = await result(
      session.propose(
        lead,
        facts(led, { quantity: counted(led) }, [
          {
            kind: 'evidence_observation',
            evidence_observation_id: theirs.id,
            revision: theirs.revision,
          },
        ]),
      ),
    )
    assert.strictEqual(foreign.error, 'validation_failed', JSON.stringify(foreign))
    assert.deepEqual(pathsOf(foreign), ['/proposal/relies_on/sources/3'])

    // Lot A's facts citing lot B's observation set beside its own.
    const otherSet = await result(
      session.propose(
        lead,
        facts(led, { quantity: counted(led) }, [
          { kind: 'observation_set', lot_id: crystal.id, version: crystal.observation_set_version },
        ]),
      ),
    )
    assert.strictEqual(otherSet.error, 'validation_failed', JSON.stringify(otherSet))
    assert.deepEqual(pathsOf(otherSet), ['/proposal/relies_on/sources/3'])
  })

  test('a doubtful field without question material, or a field both given and undetermined, stores nothing', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const session = tools(batch)
    const lead = await running(batch.fixture, batch.leadAttempt)
    const led = await ledLot(batch)
    const issuesOf = (refused: { issues?: { path: string; rule: string }[] }) =>
      (refused.issues ?? []).map((issue) => `${issue.rule} ${issue.path}`)
    const low = { ...counted(led, '50'), confidence: 'low' }
    const before = await lotFacts(batch, led.lot.id)

    const bare = await result(session.propose(lead, facts(led, { quantity: low })))
    assert.strictEqual(bare.error, 'validation_failed', JSON.stringify(bare))
    assert.deepEqual(issuesOf(bare), ['question_material_required /proposal/quantity/question'])
    assert.strictEqual(await lotFacts(batch, led.lot.id), before)

    const contradicted = await result(
      session.propose(lead, {
        proposal: {
          schema_version: 'examine-identity/2',
          subject_id: led.lot.id,
          summary: 'Red LEDs.',
          sources: [led.note],
          relies_on: { fields: ['identity'], sources: [led.note, led.set, led.relied] },
          markings: [{ observation_id: led.observation.id, text: ['LED 0603 red'] }],
          candidates: [{ mpn: 'LTST-C191KRKT', confidence: 'high', sources: [led.reading] }],
          undetermined: { mpn: { why: 'The reel label is torn.' } },
          questions: { mpn: { prompt: 'Which part number is on the reel?', free_text: true } },
        },
      }),
    )
    assert.strictEqual(contradicted.error, 'validation_failed', JSON.stringify(contradicted))
    assert.deepEqual(issuesOf(contradicted), [
      'undetermined_contradicted /proposal/undetermined/mpn',
    ])
    assert.strictEqual(await lotFacts(batch, led.lot.id), before)

    const asked = {
      ...low,
      question: { prompt: 'How many LEDs are on the reel?', free_text: true },
    }
    const published = await result(session.propose(lead, facts(led, { quantity: asked })))
    assert.strictEqual(published.ok, true, JSON.stringify(published))
    assert.strictEqual(await lotFacts(batch, led.lot.id), published.id)
  })

  test('an operator’s quantity, by an edit or an answer, takes precedence over the facts and leaves them current', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const session = tools(batch)
    const lead = await running(fixture, batch.leadAttempt)
    const led = await ledLot(batch)
    const identity = await lotIdentity(batch, led.lot.id)
    const generation = await matchGeneration(batch, led.lot.id)

    // The agent's own open question about the quantity leaves the facts current, as does its answer.
    const asked = await result(session.propose(lead, facts(led, { quantity: counted(led) })))
    assert.strictEqual(asked.ok, true, JSON.stringify(asked))
    const question = await result(session.ask(lead, syntheticQuestion(led.lot.id)))
    assert.strictEqual(question.ok, true, JSON.stringify(question))
    const open = (await currentness(batch, [String(asked.id), identity])).get(String(asked.id))!
    assert.deepEqual(open.provisionalQuestionIds, [])
    assert.deepEqual(
      (await currentness(batch, [identity])).get(identity)!.provisionalQuestionIds,
      [],
    )
    const { digest } = await inputOf(fixture, batch.leadAttempt)
    const answered = await fixture.http(`/batches/${batchId}/questions/${question.id}/answers`, {
      schema_version: 'bench-intake-answer/2',
      expected_question_revision: '1',
      expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
      attempt_id: batch.leadAttempt,
      input_sha256: digest,
      steps: [
        { step_id: 'left', value: { kind: 'number', value: '480', basis: 'counted' } },
        { step_id: 'packing', value: { kind: 'choice', option_id: 'reel' } },
      ],
    })
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    assert.strictEqual(await staleReason(batch, String(asked.id)), null)
    assert.strictEqual(await staleReason(batch, identity), null)

    // The operator setting the quantity leaves the next record current too.
    assert.strictEqual((await result(session.read_batch(lead, {}))).ok, true)
    const recounted = await result(
      session.propose(lead, facts(await ledLot(batch), { quantity: counted(led, '480') })),
    )
    assert.strictEqual(recounted.ok, true, JSON.stringify(recounted))
    await edit(fixture, batchId, {
      kind: 'lot',
      id: led.lot.id,
      quantity: { mode: 'set', value: '470' },
    })
    assert.strictEqual(await staleReason(batch, String(recounted.id)), null)
    assert.strictEqual(await staleReason(batch, identity), null)
    assert.strictEqual(await matchGeneration(batch, led.lot.id), generation)
  })

  test('facts published while Research runs reach its brief; a new identity leaves them current', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture } = batch
    const session = tools(batch)
    const lead = await running(fixture, batch.leadAttempt)
    const led = await ledLot(batch)
    const identity = await lotIdentity(batch, led.lot.id)
    const generation = await matchGeneration(batch, led.lot.id)
    const research = await stageJob(batch, 'led 0603 red', 'research')
    const researcher = await running(fixture, research.attemptId)

    const recounted = await result(
      session.propose(lead, facts(led, { quantity: counted(led, '450') })),
    )
    assert.strictEqual(recounted.ok, true, JSON.stringify(recounted))
    assert.strictEqual(await staleReason(batch, identity), null)
    assert.strictEqual(await matchGeneration(batch, led.lot.id), generation)
    const job = await fixture.db.pool.query<{ current_attempt_id: string }>(
      'SELECT current_attempt_id FROM processing_job WHERE id=$1',
      [research.jobId],
    )
    assert.strictEqual(job.rows[0].current_attempt_id, research.attemptId)
    const first = await result(session.read_lot(researcher, { lot_id: led.lot.id }))
    assert.strictEqual(first.ok, true, JSON.stringify(first))
    const entries = [...(first.brief?.entries ?? [])]
    for (let token = first.brief?.next_page_token; token;) {
      const page = await result(
        session.read_lot(researcher, { lot_id: led.lot.id, page_token: token }),
      )
      entries.push(...(page.brief?.entries ?? []))
      token = page.brief?.next_page_token
    }
    const entry = entries.find((item) => item.kind === 'facts')
    assert.ok(entry && entry.kind === 'facts', JSON.stringify(entries.map((item) => item.kind)))
    assert.strictEqual(entry.proposal_id, recounted.id)
    assert.deepEqual((entry.proposal as { quantity: { value: string } }).quantity.value, '450')

    // A republished identity retires the earlier one and searches again; the facts stay current.
    const republished = await result(
      session.propose(lead, {
        proposal: {
          schema_version: 'examine-identity/2',
          subject_id: led.lot.id,
          summary: 'Red 0603 LEDs.',
          sources: [led.note],
          relies_on: { fields: ['markings', 'identity'], sources: [led.note, led.set, led.relied] },
          markings: [{ observation_id: led.observation.id, text: ['LED 0603 red'] }],
          candidates: [{ type: 'LED 0603 red', confidence: 'medium', sources: [led.reading] }],
        },
      }),
    )
    assert.strictEqual(republished.ok, true, JSON.stringify(republished))
    assert.notStrictEqual(await staleReason(batch, identity), null)
    assert.notStrictEqual(await matchGeneration(batch, led.lot.id), generation)
    assert.strictEqual(await staleReason(batch, String(recounted.id)), null)
    assert.strictEqual(await lotFacts(batch, led.lot.id), recounted.id)
  })

  test('a quantity read from a label observation opens its crop from session history', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const session = tools(batch)
    const lead = await running(fixture, batch.leadAttempt)
    const led = await ledLot(batch)
    const published = await result(session.propose(lead, facts(led, { quantity: counted(led) })))
    assert.strictEqual(published.ok, true, JSON.stringify(published))

    const read = await fixture.http(`/batches/${batchId}/processing/${batch.leadJob}/history`)
    assert.strictEqual(read.status, 200, JSON.stringify(read.value))
    const history = read.value as SessionHistoryDto
    const entry = history.entries.find(
      (item) => item.details.kind === 'proposal' && item.details.proposal_id === published.id,
    )
    assert.ok(entry, JSON.stringify(history.entries.map((item) => item.summary)))
    assert.ok(
      entry.links.some(
        (link) =>
          JSON.stringify(link) ===
          JSON.stringify({ kind: 'map', observation_id: led.observation.id }),
      ),
      JSON.stringify(entry.links),
    )
    assert.ok(
      entry.links.some(
        (link) =>
          (link as { kind: string; version_id?: string }).kind === 'capture_evidence' &&
          (link as { version_id: string }).version_id === led.observation.evidence_version_id,
      ),
      JSON.stringify(entry.links),
    )
  })
})
