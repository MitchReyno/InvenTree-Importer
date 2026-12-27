import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import { processingFixture } from '#test/support/processing.ts'
import { lotSession } from '#test/support/sessions.ts'
import { singleProvider } from '#test/support/agent-settings.ts'
import { transaction } from '#/db/database.ts'
import { saveAgentSettings } from '#/agents/settings.service.ts'
import { claimSessionSlot, releaseSessionSlot, sessionSlotsToSpare } from './slots.service.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { matchGate } from '#/processing/match/gate.service.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { requeueLot } from '#test/support/stage-sessions.ts'
import { existingPart } from '#test/support/match-lots.ts'
import { queueSessionResume, runSessionTurn } from './session-runner.service.ts'

useSystemClock()

describe('session slots to spare', () => {
  type Fixture = Awaited<ReturnType<typeof processingFixture>>

  /** Read on the `agent_writer` connection, as the lot claim reads it. */
  function spare(fixture: Fixture) {
    return transaction(fixture.writer.pool, (client) => sessionSlotsToSpare(client, fixture.config))
  }

  async function limit(fixture: Fixture, value: number) {
    const current = await fixture.http('/agent-settings')
    await saveAgentSettings(
      fixture.api.pool,
      fixture.config,
      singleProvider({
        expected_revision: (current.value as { revision: string }).revision,
        selection: { provider: 'claude', authentication: 'api_key', model: 'claude-sonnet-5-5' },
        session_concurrency: value,
      }),
    )
  }

  test('the limit, less the held slots, less the queued sessions waiting for a slot', async () => {
    const fixture = await processingFixture()
    try {
      const capture = await fixture.seedCapture()
      // Nothing queued and nothing held: the default limit of 3.
      assert.strictEqual(await spare(fixture), 3)

      const first = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })
      await lotSession(fixture, capture, capture.packetB, { state: 'queued' })
      assert.strictEqual(await spare(fixture), 1)

      // A claim moves a session from the queue to a slot, which leaves the same room.
      const claimed = await transaction(fixture.runner.pool, (client) =>
        claimSessionSlot(client, fixture.config, first.attempt),
      )
      assert.strictEqual(claimed, true)
      assert.strictEqual(await spare(fixture), 1)

      await limit(fixture, 2)
      assert.strictEqual(await spare(fixture), 0)
      // More waiting than free never goes below zero.
      await limit(fixture, 1)
      assert.strictEqual(await spare(fixture), 0)

      // Settlement frees the slot and the session leaves the queue.
      await limit(fixture, 3)
      await transaction(fixture.runner.pool, async (client) => {
        await releaseSessionSlot(client, first.attempt)
        await client.query(
          "UPDATE agent_session SET session_state='finished' WHERE attempt_id=$1",
          [first.attempt],
        )
      })
      assert.strictEqual(await spare(fixture), 2)
    } finally {
      await fixture.dispose()
    }
  })

  describe('lots Match holds in the slot queue', () => {
    test('a lot Match holds keeps no place in the slot queue ahead of runnable work', async (t) => {
      const batch = await formedBatch(t, { stageInputs: true })
      const { fixture, batchId } = batch
      const current = await fixture.http('/agent-settings')
      await saveAgentSettings(
        fixture.api.pool,
        fixture.config,
        singleProvider({
          expected_revision: (current.value as { revision: string }).revision,
          selection: { provider: 'claude', authentication: 'api_key', model: 'claude-sonnet-5-5' },
          session_concurrency: 1,
        }),
      )
      const crystal = await batch.lot('16 mhz crystal')
      const led = await batch.lot('led 0603 red')
      const attempts = [
        ...(await batch.successors(crystal.id)),
        ...(await batch.successors(led.id)),
      ]
      const created = await fixture.db.pool.query<{ id: string; subject_id: string }>(
        `SELECT a.id, j.subject_id FROM processing_attempt a JOIN processing_job j ON j.id=a.job_id
     JOIN agent_session s ON s.attempt_id=a.id
     WHERE a.id = ANY($1::uuid[]) ORDER BY s.queued_since, a.id`,
        [attempts.map((row) => row.attempt_id)],
      )
      // Hold the lot with the oldest queued session; the other lot's first session, queued behind
      // it, still claims the one slot.
      const held = created.rows[0].subject_id
      const runnable = created.rows.find((row) => row.subject_id !== held)!
      assert.ok(created.rows.indexOf(runnable) > 0)
      await transaction(fixture.runner.pool, async (client) => {
        assert.strictEqual(await claimSessionSlot(client, fixture.config, runnable.id), false)
      })
      const checked = await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [held] })
      assert.strictEqual(checked.status, 202, JSON.stringify(checked.value))
      await transaction(fixture.runner.pool, async (client) => {
        assert.strictEqual(await claimSessionSlot(client, fixture.config, runnable.id), true)
      })
    })

    test('a lot relinked by a path that asks Match nothing keeps no place in the slot queue', async (t) => {
      const batch = await formedBatch(t, { stageInputs: true })
      const { fixture, batchId } = batch
      const current = await fixture.http('/agent-settings')
      await saveAgentSettings(
        fixture.api.pool,
        fixture.config,
        singleProvider({
          expected_revision: (current.value as { revision: string }).revision,
          selection: { provider: 'claude', authentication: 'api_key', model: 'claude-sonnet-5-5' },
          session_concurrency: 1,
        }),
      )
      const crystal = await batch.lot('16 mhz crystal')
      const led = await batch.lot('led 0603 red')
      const attempts = [
        ...(await batch.successors(crystal.id)),
        ...(await batch.successors(led.id)),
      ]
      const created = await fixture.db.pool.query<{ id: string; subject_id: string }>(
        `SELECT a.id, j.subject_id FROM processing_attempt a JOIN processing_job j ON j.id=a.job_id
     JOIN agent_session s ON s.attempt_id=a.id
     WHERE a.id = ANY($1::uuid[]) ORDER BY s.queued_since, a.id`,
        [attempts.map((row) => row.attempt_id)],
      )
      const held = created.rows[0].subject_id
      const runnable = created.rows.find((row) => row.subject_id !== held)!
      const { part } = await existingPart(fixture, batchId, '29')
      await transaction(fixture.runner.pool, async (client) => {
        assert.strictEqual(await claimSessionSlot(client, fixture.config, runnable.id), false)
      })
      // Written directly: no hook requests a search, so only the queue scan sees the new target.
      await fixture.db.pool.query('UPDATE capture_lot SET part_subject_id=$2 WHERE id=$1', [
        held,
        part.id,
      ])
      await transaction(fixture.runner.pool, async (client) => {
        assert.strictEqual(await claimSessionSlot(client, fixture.config, runnable.id), true)
      })
    })

    test('a stage sealed under an earlier outcome, as when New Part could not queue, keeps no queue place', async (t) => {
      const batch = await formedBatch(t, { stageInputs: true })
      const { fixture } = batch
      const current = await fixture.http('/agent-settings')
      await saveAgentSettings(
        fixture.api.pool,
        fixture.config,
        singleProvider({
          expected_revision: (current.value as { revision: string }).revision,
          selection: { provider: 'claude', authentication: 'api_key', model: 'claude-sonnet-5-5' },
          session_concurrency: 1,
        }),
      )
      const crystal = await batch.lot('16 mhz crystal')
      const led = await batch.lot('led 0603 red')
      // The crystal's Images is sealed under an outcome revision Match no longer has in force.
      const crystalPins = (
        await fixture.db.pool.query<{ pin: string }>(
          `SELECT unnest(ARRAY(SELECT jsonb_array_elements_text(convert_from(i.manifest_bytes,'UTF8')::jsonb->'pinned_proposal_ids'))) AS pin
       FROM processing_job j JOIN processing_attempt a ON a.id=j.current_attempt_id
       JOIN processing_attempt_lot ml ON ml.attempt_id=a.id AND ml.job_id=j.id
       JOIN processing_input i ON i.id=ml.input_id WHERE j.subject_id=$1 AND j.stage='images'`,
          [crystal.id],
        )
      ).rows.map((row) => row.pin)
      const stale = await requeueLot(
        fixture,
        batch.batchId,
        crystal.id,
        'images',
        {
          outcome: { revision: '999', basis: { kind: 'decision', decision: 'add_stock' } },
          mode: { stage: 'images', mode: 'stock', part_image: false },
        },
        crystalPins,
      )
      // It is the oldest queued session.
      await fixture.db.pool.query(
        `UPDATE agent_session SET queued_since=queued_since - interval '1 hour' WHERE attempt_id=$1`,
        [stale],
      )
      const gate = await transaction(fixture.runner.pool, async (client) => {
        const sealed = await client.query<{ manifest_bytes: Buffer; manifest_digest: Buffer }>(
          `SELECT i.manifest_bytes, i.manifest_digest FROM processing_attempt a
       JOIN processing_input i ON i.id=a.input_id WHERE a.id=$1`,
          [stale],
        )
        const input = decodeSessionInput(
          sealed.rows[0].manifest_bytes,
          sealed.rows[0].manifest_digest,
        )
        return matchGate(client, crystal.id, 'images', 'match' in input ? input.match : undefined)
      })
      assert.deepEqual(gate, { allowed: false, reason: 'outcome_changed' })
      const runnable = await fixture.db.pool.query<{ id: string }>(
        `SELECT a.id FROM processing_attempt a JOIN processing_job j ON j.id=a.job_id
     JOIN agent_session s ON s.attempt_id=a.id
     WHERE j.subject_id=$1 AND a.state='queued' ORDER BY s.queued_since, a.id LIMIT 1`,
        [led.id],
      )
      // Only the crystal's Research, still current, is ahead of the LED's first session.
      const crystalResearch = (await batch.successors(crystal.id)).find(
        (row) => row.stage === 'research',
      )!
      await fixture.db.pool.query(
        `UPDATE agent_session SET queued_since=now() + interval '1 hour' WHERE attempt_id=$1`,
        [crystalResearch.attempt_id],
      )
      await transaction(fixture.runner.pool, async (client) => {
        assert.strictEqual(
          await claimSessionSlot(client, fixture.config, runnable.rows[0].id),
          true,
        )
      })
    })
  })

  describe('the order lot sessions take slots', () => {
    test('Research and Images take slots alongside the running lead session', async (t) => {
      const { fixture, lot, successors } = await formedBatch(t)
      const led = await lot('led 0603 red')
      const rows = await successors(led.id)
      await transaction(fixture.runner.pool, async (client) => {
        for (const row of rows) {
          assert.strictEqual(await claimSessionSlot(client, fixture.config, row.attempt_id), true)
        }
      })
      const held = await fixture.db.pool.query(
        'SELECT 1 FROM agent_slot WHERE attempt_id IS NOT NULL',
      )
      assert.strictEqual(held.rowCount, 2)
    })

    test('a resumed lead session starts ahead of older queued per-lot sessions', async (t) => {
      const { fixture, leadJob, leadAttempt, lot, successors } = await formedBatch(t)
      const current = await fixture.http('/agent-settings')
      await saveAgentSettings(
        fixture.api.pool,
        fixture.config,
        singleProvider({
          expected_revision: (current.value as { revision: string }).revision,
          selection: { provider: 'claude', authentication: 'api_key', model: 'claude-sonnet-5-5' },
          session_concurrency: 1,
        }),
      )
      await transaction(fixture.runner.pool, (client) => queueSessionResume(client, leadJob))
      const [first] = await successors((await lot('led 0603 red')).id)
      // Nothing holds a slot, so only queue order decides.
      const held = await fixture.db.pool.query(
        'SELECT 1 FROM agent_slot WHERE attempt_id IS NOT NULL',
      )
      assert.strictEqual(held.rowCount, 0)
      await transaction(fixture.runner.pool, async (client) => {
        assert.strictEqual(await claimSessionSlot(client, fixture.config, first.attempt_id), false)
        assert.strictEqual(await claimSessionSlot(client, fixture.config, leadAttempt), true)
      })
    })

    test('a gated Inventory never holds back the Research and Images it waits for', async (t) => {
      const { fixture, deps, batchId, read, lot, successors } = await formedBatch(t)
      const led = await lot('led 0603 red')
      const [images, research] = await successors(led.id)
      for (const row of [images, research]) {
        await runSessionTurn(deps, row.attempt_id, new AbortController().signal)
      }
      const started = await fixture.http(`/batches/${batchId}/processing`, {
        schema_version: 'bench-intake-processing/1',
        expected_capture_revision: (await read()).revision,
        subject_ids: [led.id],
        stages: ['inventory'],
      })
      assert.strictEqual(started.status, 202)
      const current = await fixture.http('/agent-settings')
      await saveAgentSettings(
        fixture.api.pool,
        fixture.config,
        singleProvider({
          expected_revision: (current.value as { revision: string }).revision,
          selection: { provider: 'claude', authentication: 'api_key', model: 'claude-sonnet-5-5' },
          session_concurrency: 1,
        }),
      )
      // Only the LED lot is in play: the crystal's queued successors are set aside.
      const crystal = await lot('16 mhz crystal')
      await fixture.db.pool.query(
        "UPDATE processing_attempt SET state='cancelled' WHERE id = ANY($1::uuid[])",
        [(await successors(crystal.id)).map((row) => row.attempt_id)],
      )
      // Research is woken after Inventory queued; Inventory must not keep it from a slot.
      await transaction(fixture.runner.pool, (client) =>
        queueSessionResume(client, research.job_id),
      )
      await transaction(fixture.runner.pool, async (client) => {
        assert.strictEqual(
          await claimSessionSlot(client, fixture.config, research.attempt_id),
          true,
        )
      })
    })

    test('a gated Inventory never holds back another lot’s ready Inventory', async (t) => {
      const { fixture, deps, batchId, read, lot, successors } = await formedBatch(t)
      const crystal = await lot('16 mhz crystal')
      const led = await lot('led 0603 red')
      for (const target of [crystal, led]) {
        for (const row of await successors(target.id)) {
          await runSessionTurn(deps, row.attempt_id, new AbortController().signal)
        }
      }
      // Crystal's Inventory is queued first, then LED's.
      for (const target of [crystal, led]) {
        const started = await fixture.http(`/batches/${batchId}/processing`, {
          schema_version: 'bench-intake-processing/1',
          expected_capture_revision: (await read()).revision,
          subject_ids: [target.id],
          stages: ['inventory'],
        })
        assert.strictEqual(started.status, 202)
      }
      // Crystal's Research result goes stale, so its Inventory waits at the gate.
      const crystalResearch = (await successors(crystal.id)).find(
        (row) => row.stage === 'research',
      )!
      await fixture.db.pool.query(
        `INSERT INTO processing_proposal_stale(proposal_id,reason)
     SELECT id,'operator_correction' FROM processing_proposal WHERE attempt_id=$1`,
        [crystalResearch.attempt_id],
      )
      const current = await fixture.http('/agent-settings')
      await saveAgentSettings(
        fixture.api.pool,
        fixture.config,
        singleProvider({
          expected_revision: (current.value as { revision: string }).revision,
          selection: { provider: 'claude', authentication: 'api_key', model: 'claude-sonnet-5-5' },
          session_concurrency: 1,
        }),
      )
      const inventory = async (lotId: string) =>
        (
          await fixture.db.pool.query<{ current_attempt_id: string }>(
            "SELECT current_attempt_id FROM processing_job WHERE subject_id=$1 AND stage='inventory'",
            [lotId],
          )
        ).rows[0].current_attempt_id
      assert.strictEqual(
        await runSessionTurn(deps, await inventory(crystal.id), new AbortController().signal),
        'queued',
      )
      await transaction(fixture.runner.pool, async (client) => {
        assert.strictEqual(
          await claimSessionSlot(client, fixture.config, await inventory(led.id)),
          true,
        )
      })
    })
  })
})
