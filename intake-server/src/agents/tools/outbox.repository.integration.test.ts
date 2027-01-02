import { useSystemClock } from '#test/support/clocks.ts'
import { processingFixture } from '#test/support/processing.ts'
import { leadSession, lotSession } from '#test/support/sessions.ts'
import { assert, describe, test } from 'vitest'
import { transaction } from '#/db/database.ts'
import { selectLatestStatuses, selectStatusLines } from './outbox.repository.ts'
import { appendSessionOutbox } from './outbox.service.ts'

useSystemClock()

describe('outbox.repository', () => {
  test('status lines are read by their place, each session’s own and no other kind', async () => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    try {
      const { pool } = fixture.db
      const capture = await fixture.seedCapture()
      const lead = (await leadSession(fixture, capture)).attempt
      const research = (await lotSession(fixture, capture, capture.packetA)).attempt
      await transaction(pool, async (client) => {
        for (const text of ['Lead one', 'Lead two', 'Lead three']) {
          await appendSessionOutbox(client, lead, { kind: 'status', payload: { text } })
        }
        await appendSessionOutbox(client, research, {
          kind: 'status',
          payload: { text: 'Research one' },
        })
        await appendSessionOutbox(client, research, {
          kind: 'lot',
          payload: { lot_id: capture.packetA.id },
        })
      })

      // Research's second row is no status line, and its third doesn't exist.
      const named = [
        [lead, '3'],
        [lead, '1'],
        [research, '1'],
        [research, '2'],
        [research, '3'],
      ]
      const { rows } = await selectStatusLines(
        pool,
        named.map(([session]) => session!),
        named.map(([, seq]) => seq!),
      )
      assert.sameDeepMembers(
        rows.map(({ session_id, seq, text }) => [session_id, seq, text]),
        [
          [lead, '3', 'Lead three'],
          [lead, '1', 'Lead one'],
          [research, '1', 'Research one'],
        ],
      )
      const latest = await selectLatestStatuses(pool, [lead, research])
      assert.sameDeepMembers(
        latest.map(({ sessionId, seq }) => [sessionId, seq]),
        [
          [lead, 3n],
          [research, 1n],
        ],
      )
    } finally {
      await fixture.dispose()
    }
  })
})
