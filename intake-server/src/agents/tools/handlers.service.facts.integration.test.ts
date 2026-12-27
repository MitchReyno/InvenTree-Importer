import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { running } from '#test/support/stage-sessions.ts'
import { result, snapshotOf, stageJob, tools } from '#test/support/stage-outputs.ts'
import {
  ledLot,
  facts,
  counted,
  staleReason,
  matchGeneration,
  lotIdentity,
  lotFacts,
} from '#test/support/lead-facts.ts'

useSystemClock()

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
})
