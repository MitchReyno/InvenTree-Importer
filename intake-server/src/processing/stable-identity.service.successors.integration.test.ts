import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { formedBatch, settleClear } from '#test/support/lot-pipeline.ts'
import { running } from '#test/support/stage-sessions.ts'
import { transaction } from '#/db/database.ts'
import { proposalCurrentnessFacts } from './read.service.ts'
import { operatorReviewService } from '#/operator-review/operator-review.service.ts'
import { runSessionTurn } from '#/agents/session/session-runner.service.ts'
import {
  citations,
  edit,
  inputOf,
  researchOutput,
  result,
  snapshotOf,
  stageJob,
  tools,
} from '#test/support/stage-outputs.ts'

useSystemClock()

// Successor sessions queued on an identity that has since changed.
describe('successors of an identity that no longer stands', () => {
  test('a successor pinned to an identity resting on a broken one doesn’t start', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId, leadAttempt } = batch
    const session = tools(batch)
    const led = await batch.lot('led 0603 red')
    const crystal = await batch.lot('16 mhz crystal')
    const [ledIdentity] = (
      await inputOf(fixture, (await stageJob(batch, 'led 0603 red', 'research')).attemptId)
    ).manifest.pinned_proposal_ids
    const lead = await running(fixture, leadAttempt)
    const { note } = citations((await inputOf(fixture, leadAttempt)).manifest)
    // The crystal's identity rests on the LED's.
    const onLed = await result(
      session.propose(lead, {
        proposal: {
          schema_version: 'examine-identity/2',
          subject_id: crystal.id,
          summary: 'A crystal, beside the LEDs.',
          sources: [note],
          relies_on: {
            fields: ['markings', 'identity'],
            sources: [
              note,
              {
                kind: 'observation_set',
                lot_id: crystal.id,
                version: crystal.observation_set_version,
              },
              { kind: 'proposal', proposal_id: ledIdentity },
            ],
          },
          markings: [{ observation_id: crystal.evidence_observation_ids![0], text: ['16 MHz'] }],
          candidates: [],
        },
      }),
    )
    assert.strictEqual(onLed.ok, true, JSON.stringify(onLed))
    await settleClear(fixture)
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    assert.deepEqual((await inputOf(fixture, research.attemptId)).manifest.pinned_proposal_ids, [
      onLed.id,
    ])
    // An LED member's reading changes by a path that writes no stale row.
    await fixture.db.pool.query(
      `UPDATE capture_evidence_observation SET readings=jsonb_set(readings, '{markings}', '["corrected"]'), revision=revision+1 WHERE id=$1`,
      [led.evidence_observation_ids![0]],
    )
    const facts = await transaction(fixture.runner.pool, (client) =>
      proposalCurrentnessFacts(client, batchId, [String(onLed.id)]),
    )
    assert.strictEqual(facts.get(String(onLed.id))?.stale, 'source_superseded')
    // The crystal's Images, claimed, doesn't start from it.
    const images = await stageJob(batch, '16 mhz crystal', 'images')
    assert.strictEqual(
      await runSessionTurn(batch.deps, images.attemptId, new AbortController().signal),
      'cancelled',
    )
    // Publishing on the crystal's identity is refused, and its Research doesn't start.
    const researcher = await running(fixture, research.attemptId)
    const refused = await result(
      session.propose(researcher, {
        proposal: researchOutput(crystal.id, (await inputOf(fixture, research.attemptId)).manifest),
      }),
    )
    assert.strictEqual(refused.error, 'stale', JSON.stringify(refused))
  })

  test('an identity built on one that isn’t stable still rests on that lot as it was', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId, leadAttempt } = batch
    const session = tools(batch)
    const led = await batch.lot('led 0603 red')
    const crystal = await batch.lot('16 mhz crystal')
    const lead = await running(fixture, leadAttempt)
    const { note } = citations((await inputOf(fixture, leadAttempt)).manifest)
    // The LED's markings, resting on a note only: not stable, so it queues nothing.
    const markingsOnly = await result(
      session.propose(lead, {
        proposal: {
          schema_version: 'examine-identity/2',
          subject_id: led.id,
          summary: 'Red 0603 LEDs, by their markings.',
          sources: [note],
          relies_on: { fields: ['markings'], sources: [note] },
          markings: [{ observation_id: led.evidence_observation_ids![0], text: ['LED 0603 red'] }],
          candidates: [],
        },
      }),
    )
    assert.strictEqual(markingsOnly.ok, true, JSON.stringify(markingsOnly))
    const onIt = await result(
      session.propose(lead, {
        proposal: {
          schema_version: 'examine-identity/2',
          subject_id: crystal.id,
          summary: 'A crystal, beside the LEDs.',
          sources: [note],
          relies_on: {
            fields: ['markings', 'identity'],
            sources: [
              note,
              {
                kind: 'observation_set',
                lot_id: crystal.id,
                version: crystal.observation_set_version,
              },
              { kind: 'proposal', proposal_id: String(markingsOnly.id) },
            ],
          },
          markings: [{ observation_id: crystal.evidence_observation_ids![0], text: ['16 MHz'] }],
          candidates: [],
        },
      }),
    )
    assert.strictEqual(onIt.ok, true, JSON.stringify(onIt))
    await settleClear(fixture)
    // The marked observation leaves the LED lot.
    await edit(fixture, batchId, {
      kind: 'observation_move',
      observation_id: led.evidence_observation_ids![0],
      lot_id: null,
    })
    const facts = await transaction(fixture.runner.pool, (client) =>
      proposalCurrentnessFacts(client, batchId, [String(onIt.id)]),
    )
    assert.notStrictEqual(facts.get(String(onIt.id))?.stale, null)
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    assert.deepEqual((await inputOf(fixture, research.attemptId)).manifest.pinned_proposal_ids, [
      onIt.id,
    ])
    assert.strictEqual(
      await runSessionTurn(batch.deps, research.attemptId, new AbortController().signal),
      'cancelled',
    )
  })

  test('a successor queued on an identity of a lot split in Review doesn’t start', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const led = await batch.lot('led 0603 red')
    const research = await stageJob(batch, 'led 0603 red', 'research')
    const [identityId] = (await inputOf(fixture, research.attemptId)).manifest.pinned_proposal_ids
    // Split without moving its observations: nothing the identity kept changes but the lot's life.
    const current = await snapshotOf(fixture, batchId)
    await operatorReviewService(fixture.db.pool, fixture.config).restructure(
      batchId,
      randomUUID(),
      {
        expected_revision: current.revision,
        preview: false,
        change: {
          kind: 'split_lot',
          lot_id: led.id,
          children: [
            { label: 'LED half A', quantity: '250' },
            { label: 'LED half B', quantity: '250' },
          ],
        },
      },
    )
    const facts = await transaction(fixture.runner.pool, (client) =>
      proposalCurrentnessFacts(client, batchId, [identityId]),
    )
    assert.notStrictEqual(facts.get(identityId)?.stale, null)
    assert.strictEqual(
      await runSessionTurn(batch.deps, research.attemptId, new AbortController().signal),
      'cancelled',
    )
  })
})
