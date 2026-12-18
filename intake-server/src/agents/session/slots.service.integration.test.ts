import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import { processingFixture } from '#test/support/processing.ts'
import { lotSession } from '#test/support/sessions.ts'
import { singleProvider } from '#test/support/agent-settings.ts'
import { transaction } from '#/db/database.ts'
import { saveAgentSettings } from '#/agents/settings.service.ts'
import { claimSessionSlot, releaseSessionSlot, sessionSlotsToSpare } from './slots.service.ts'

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

  test('the limit, less the held slots and the lane, less the queued sessions waiting for a slot', async () => {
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

      // A `/1` lane holder counts as one slot.
      await fixture.db.pool.query(
        'INSERT INTO processing_lane(actor_id,attempt_id) VALUES($1,$2)',
        [fixture.identity.actor, first.attempt],
      )
      assert.strictEqual(await spare(fixture), 1)
    } finally {
      await fixture.dispose()
    }
  })
})
