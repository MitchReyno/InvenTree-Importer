import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { expect, describe, test } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import pg from 'pg'
import { processingFixture } from '#test/support/processing.ts'
import { appendEvent } from '#/db/authority.ts'
import { transaction } from '#/db/database.ts'
import { UI_EVENT_CHANNEL } from './ui-events-channel.ts'

useSystemClock()

describe('Match sweep wake-ups', () => {
  test('one notification per committed transaction that appends events, none for a rollback', async (t) => {
    const fixture = await processingFixture()
    const streamId = randomUUID()
    await fixture.db.pool.query('INSERT INTO ui_stream(id, stream_key) VALUES ($1, $2)', [
      streamId,
      `test:${streamId}`,
    ])
    const listener = new pg.Client({ connectionString: fixture.api.url })
    // The listener closes first: disposal drops a database it is connected to.
    testCleanup(t).after(async () => {
      await listener.end().catch(() => undefined)
      await fixture.dispose()
    })
    const received: string[] = []
    listener.on('notification', (message) => received.push(message.channel))
    await listener.connect()
    await listener.query(`LISTEN ${UI_EVENT_CHANNEL}`)

    // The API role has no EXECUTE on the trigger function, yet its appends commit.
    await transaction(fixture.api.pool, async (client) => {
      await appendEvent(client, streamId, 'processing_changed', { batch_id: streamId })
      await appendEvent(client, streamId, 'processing_changed', { batch_id: streamId })
    })
    await expect(
      transaction(fixture.api.pool, async (client) => {
        await appendEvent(client, streamId, 'processing_changed', { batch_id: streamId })
        throw new Error('rolled_back')
      }),
    ).rejects.toThrow(/rolled_back/)
    await delay(300)
    assert.deepEqual(received, [UI_EVENT_CHANNEL])
    const head = await fixture.db.pool.query<{ head: string }>(
      'SELECT head::text AS head FROM ui_stream WHERE id=$1',
      [streamId],
    )
    assert.strictEqual(head.rows[0].head, '2')
  })
})
