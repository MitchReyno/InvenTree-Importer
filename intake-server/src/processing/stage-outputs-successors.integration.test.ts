import { useSystemClock } from '#test/support/clocks.ts'
// Successor sessions queued on an identity that has since changed.
import { assert, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { formedBatch, settleClear } from '#test/support/lot-pipeline.ts'
import { running } from '#test/support/stage-sessions.ts'
import { transaction } from '#/db/database.ts'
import { proposalCurrentnessFacts } from '#/processing/read.service.ts'
import { operatorReviewService } from '#/operator-review/operator-review.service.ts'
import { submitSessionInbox } from '#/agents/tools/inbox.service.ts'
import { wakePendingSessions } from '#/agents/session/session-execution.service.ts'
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

describe('stage-outputs-successors', () => {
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

  test('a /7 successor that has run waits, rather than resumes, once its identity no longer matches Capture', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture } = batch
    const crystal = await batch.lot('16 mhz crystal')
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    assert.strictEqual(
      await runSessionTurn(batch.deps, research.attemptId, new AbortController().signal),
      // The synthetic Research asks about the count and waits for the answer.
      'waiting_input',
    )
    await fixture.db.pool.query(
      `UPDATE capture_evidence_observation SET readings=jsonb_set(readings, '{markings}', '["corrected"]'), revision=revision+1 WHERE id=$1`,
      [crystal.evidence_observation_ids![0]],
    )
    // Match also holds this member. The wake sweep must still dispatch its one repair,
    // without granting a provider turn or giving that repair a place ahead of runnable work.
    await fixture.db.pool.query("UPDATE processing_match SET state='held' WHERE lot_id=$1", [
      crystal.id,
    ])
    // Operator chat wakes it.
    await submitSessionInbox(fixture.api.pool, {
      binding: fixture.config,
      lineageId: research.jobId,
      actorId: fixture.config.actorId,
      idempotencyKey: 'chat-after-correction',
      kind: 'chat',
      payload: { text: 'Read it again.' },
    })
    const dispatched: string[] = []
    const sweep = () =>
      wakePendingSessions(fixture.runner.pool, fixture.config, {
        getWorkflow: async () => null,
        enqueue: async (_options: unknown, attemptId: string) => {
          dispatched.push(attemptId)
        },
      } as never)
    await sweep()
    assert.ok(dispatched.includes(research.attemptId))

    const turns = async () =>
      (
        await fixture.db.pool.query<{ turns: string }>(
          'SELECT turn_count::text AS turns FROM agent_session WHERE attempt_id=$1',
          [research.attemptId],
        )
      ).rows[0].turns
    const before = await turns()
    const events = async () =>
      (
        await fixture.db.pool.query<{ count: string }>(
          `SELECT count(*)::text FROM ui_event e JOIN capture_batch b ON b.stream_id=e.stream_id
         WHERE b.id=$1`,
          [batch.batchId],
        )
      ).rows[0].count
    const repairDeps = {
      ...batch.deps,
      turnCapacity: () => assert.fail('a parked repair requested a slot'),
    }
    const eventsBefore = Number(await events())
    // It stays queued, without a turn, until the lead's next identity releases it; the repair is
    // published once, and refusing again publishes nothing.
    assert.strictEqual(
      await runSessionTurn(repairDeps, research.attemptId, new AbortController().signal),
      'queued',
    )
    assert.strictEqual(await turns(), before)
    const eventsAfter = Number(await events())
    assert.ok(eventsAfter > eventsBefore)
    assert.strictEqual(
      await runSessionTurn(repairDeps, research.attemptId, new AbortController().signal),
      'queued',
    )
    assert.strictEqual(Number(await events()), eventsAfter)
    dispatched.length = 0
    await sweep()
    assert.strictEqual(dispatched.includes(research.attemptId), false)
    const [identityId] = (await inputOf(fixture, research.attemptId)).manifest.pinned_proposal_ids
    const stale = await fixture.db.pool.query(
      'SELECT 1 FROM processing_proposal_stale WHERE proposal_id=$1',
      [identityId],
    )
    assert.strictEqual(stale.rowCount, 1)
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
