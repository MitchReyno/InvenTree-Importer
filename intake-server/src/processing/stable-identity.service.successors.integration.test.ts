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
  revisions,
} from '#test/support/stage-outputs.ts'
import type { SessionRevisionV2Dto } from '@invimport/contracts'
import { pinnedIdentityCurrent } from './stable-identity.service.ts'
import type { PoolClient } from 'pg'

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

  describe('an identity changed by an edit nothing recorded', () => {
    test('an edit no stale write covers is caught when Review is read and when a successor is claimed', async (t) => {
      const batch = await formedBatch(t, { stageInputs: true })
      const { fixture, batchId, leadJob } = batch
      const crystal = await batch.lot('16 mhz crystal')
      const research = await stageJob(batch, '16 mhz crystal', 'research')
      const pinned = (await inputOf(fixture, research.attemptId)).manifest.pinned_proposal_ids
      const [identityId] = pinned
      // Both are reads only, as the read-only Processing read and Start fresh preflight need.
      const readOnly = <T>(read: (client: PoolClient) => Promise<T>) =>
        transaction(fixture.runner.pool, async (client) => {
          await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
          return read(client)
        })
      const currentness = () =>
        readOnly((client) => proposalCurrentnessFacts(client, batchId, [identityId]))
      assert.strictEqual((await currentness()).get(identityId)?.stale, null)
      // Changed by a path that writes no stale row: here, straight in the database. A count says
      // nothing of what the item is; a reading does.
      const change = (set: string) =>
        fixture.db.pool.query(
          `UPDATE capture_evidence_observation SET ${set}, revision=revision+1 WHERE id=$1`,
          [crystal.evidence_observation_ids![0]],
        )
      await change('visible_count=7')
      assert.strictEqual((await currentness()).get(identityId)?.stale, null)
      assert.strictEqual(await readOnly((client) => pinnedIdentityCurrent(client, pinned)), true)
      await change(`readings=jsonb_set(readings, '{markings}', '["32 MHz"]')`)
      // Review reads the identity as stale before anything writes it so.
      assert.strictEqual((await currentness()).get(identityId)?.stale, 'source_superseded')
      const rowsBefore = await fixture.db.pool.query(
        'SELECT 1 FROM processing_proposal_stale WHERE proposal_id=$1',
        [identityId],
      )
      assert.strictEqual(rowsBefore.rowCount, 0)
      assert.strictEqual(await readOnly((client) => pinnedIdentityCurrent(client, pinned)), false)
      // The claim doesn't start Research from it; the identity is stale and the lead is told.
      assert.strictEqual(
        await runSessionTurn(batch.deps, research.attemptId, new AbortController().signal),
        'cancelled',
      )
      const stale = await fixture.db.pool.query<{ reason: string }>(
        'SELECT reason FROM processing_proposal_stale WHERE proposal_id=$1',
        [identityId],
      )
      assert.strictEqual(stale.rows[0]?.reason, 'source_superseded')
      const told = (await revisions(fixture, leadJob)).flatMap((item) => item.changes ?? [])
      assert.ok(
        told.some((change) => change.kind === 'proposal' && change.proposal_id === identityId),
        JSON.stringify(told),
      )
      // Images, claimed after, doesn't start either, and the lead is told once.
      const images = await stageJob(batch, '16 mhz crystal', 'images')
      assert.strictEqual(
        await runSessionTurn(batch.deps, images.attemptId, new AbortController().signal),
        'cancelled',
      )
      const notices = await fixture.db.pool.query<{ payload: SessionRevisionV2Dto }>(
        'SELECT payload FROM agent_session_inbox WHERE session_lineage_id=$1 AND idempotency_key=$2',
        [leadJob, `basis:${identityId}`],
      )
      assert.strictEqual(notices.rowCount, 1)
      // Who made the change isn't known, so the app is named as finding it.
      assert.deepEqual(notices.rows[0].payload.source, { kind: 'app' })
    })
  })

  describe('an identity of a lot split in Review', () => {
    test('an identity citing the set of a lot split in Review isn’t current, and can’t be published again', async (t) => {
      const batch = await formedBatch(t, { stageInputs: true })
      const { fixture, batchId, leadAttempt } = batch
      const session = tools(batch)
      const led = await batch.lot('led 0603 red')
      const crystal = await batch.lot('16 mhz crystal')
      const { note } = citations((await inputOf(fixture, leadAttempt)).manifest)
      const beside = {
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
              { kind: 'observation_set', lot_id: led.id, version: led.observation_set_version },
            ],
          },
          markings: [{ observation_id: crystal.evidence_observation_ids![0], text: ['16 MHz'] }],
          candidates: [],
        },
      }
      const published = await result(session.propose(await running(fixture, leadAttempt), beside))
      assert.strictEqual(published.ok, true, JSON.stringify(published))
      const research = await stageJob(batch, '16 mhz crystal', 'research')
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
        proposalCurrentnessFacts(client, batchId, [String(published.id)]),
      )
      assert.notStrictEqual(facts.get(String(published.id))?.stale, null)
      const again = await result(session.propose(await running(fixture, leadAttempt), beside))
      assert.strictEqual(again.error, 'stale', JSON.stringify(again))
      assert.strictEqual(
        await runSessionTurn(batch.deps, research.attemptId, new AbortController().signal),
        'cancelled',
      )
    })
  })
})
