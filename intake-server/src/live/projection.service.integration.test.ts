import { useSystemClock } from '#test/support/clocks.ts'
import { processingFixture } from '#test/support/processing.ts'
import { leadSession } from '#test/support/sessions.ts'
import { validate, type SessionHistoryDto } from '@invimport/contracts'
import { assert, describe, test } from 'vitest'
import { latestStatuses } from '#/agents/tools/outbox.service.ts'
import { issueSessionCapability } from '#/agents/tools/capability.service.ts'
import { sessionTools } from '#/agents/tools/handlers.service.ts'
import { transaction } from '#/db/database.ts'
import { liveProjection } from './projection.service.ts'

useSystemClock()

describe('projection.service', () => {
  test('an agent’s status lines reach the next window as the page’s own reads have them', async () => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    try {
      const capture = await fixture.seedCapture()
      const lead = await leadSession(fixture, capture)
      const token = await transaction(fixture.runner.pool, (client) =>
        issueSessionCapability(client, lead.attempt),
      )
      const handlers = sessionTools({
        pool: fixture.runner.pool,
        writerPool: fixture.writer.pool,
        config: fixture.config,
        statusIntervalMs: 0,
        imageBudget: new Map(),
      })

      const windowSince = async (cursors: { stream_id: string; sequence: string }[]) => {
        const { heads } = await liveProjection(fixture.api.pool, fixture.config, cursors)
        const head = heads.find(({ batch_id }) => batch_id === capture.batch.id)!

        return { ...head, cursors: [{ stream_id: head.stream_id, sequence: head.sequence }] }
      }

      const before = await windowSince([])
      for (const text of ['Reading the label', 'Counting the reel']) {
        const { result } = await handlers.status(token, { text })
        assert.isTrue(result.ok, JSON.stringify(result))
      }
      const { topics, progress } = await windowSince(before.cursors)
      assert.deepEqual(topics, ['status'])
      assert.isTrue(progress.statusCovered)
      assert.lengthOf(progress.sessions, 1)
      const [session] = progress.sessions
      const latest = (await latestStatuses(fixture.db.pool, [lead.attempt])).get(lead.attempt)
      assert.deepEqual(session!.status, latest)
      assert.strictEqual(session!.session_id, lead.attempt)

      const read = await fixture.http(`/batches/${capture.batch.id}/processing/${lead.job}/history`)
      validate('SessionHistory', read.value)
      const shown = (read.value as SessionHistoryDto).entries
      assert.deepEqual(
        session!.entries.toReversed(),
        shown.map(({ id, at, summary }) => ({ id, at, summary })),
      )
      // A page that ends where the window's lowest line sits has nothing of the window below it.
      const below = await fixture.http(
        `/batches/${capture.batch.id}/processing/${lead.job}/history?before=${session!.min_sort}`,
      )
      assert.deepEqual((below.value as SessionHistoryDto).entries, [])
    } finally {
      await fixture.dispose()
    }
  })
})
