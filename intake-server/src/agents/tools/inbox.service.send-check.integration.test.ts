import { randomUUID } from 'node:crypto'
import type { ProcessingSnapshotDto } from '@invimport/contracts'
import { assert, describe, test } from 'vitest'
import { captureRevision, edit } from '#test/support/batch-routes.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { jobRevision } from '#test/support/continuation.ts'
import { withSessions } from '#test/support/session-questions.ts'
import { lotSession } from '#test/support/sessions.ts'
import { transaction } from '#/db/database.ts'
import { cancelProcessing } from '#/processing/jobs/jobs.service.ts'
import { lotRegrouped } from '#/processing/regroup.service.ts'
import { recordsReader } from '#/records/reader.service.ts'

useSystemClock()

type Fixture = Parameters<Parameters<typeof withSessions>[0]>[0]['fixture']

describe('sending a session a message', () => {
  /** Sends as the page does; the code it is refused with, or its receipt. */
  function sender(fixture: Fixture, batchId: string, session: { job: string; attempt: string }) {
    return async (key: string, query = '') => {
      const sent = await fixture.http(
        `/batches/${batchId}/processing/${session.job}/inbox${query}`,
        {
          idempotency_key: key,
          text: 'Count them again.',
          attempt_id: session.attempt,
        },
      )
      const value = sent.value as { code?: string; item_id?: string }
      return value.code ?? value.item_id
    }
  }

  /** Whether the Processing read says the job's session takes a message. */
  const eligible = async (fixture: Fixture, batchId: string, job: string) => {
    const { value } = await fixture.http(`/batches/${batchId}/processing`)
    const { jobs } = value as ProcessingSnapshotDto

    return jobs.find(({ id }) => id === job)!.chat_eligible
  }

  const stored = async (fixture: Fixture, job: string) => {
    const { rows } = await fixture.db.pool.query<{ items: string; events: string }>(
      `SELECT (SELECT count(*) FROM agent_session_inbox WHERE session_lineage_id=$1) AS items,
              (SELECT count(*) FROM ui_event WHERE kind='session_inbox_changed') AS events`,
      [job],
    )
    return rows[0]
  }

  test('a cancelled session takes nothing new while it still says running, and replays its receipt', async () => {
    await withSessions(async ({ fixture, capture, a }) => {
      const batchId = capture.batch.id
      const send = sender(fixture, batchId, a)
      const key = randomUUID()
      const receipt = await send(key)
      assert.isTrue(await eligible(fixture, batchId, a.job))
      await cancelProcessing(fixture.api.pool, fixture.config, batchId, a.job, randomUUID(), {
        expected_revision: await jobRevision(fixture, a.job),
        attempt_id: a.attempt,
      })
      // Nothing has settled the turn, and the job still names the attempt.
      const { rows } = await fixture.db.pool.query(
        `SELECT s.session_state, j.current_attempt_id FROM agent_session s
         JOIN processing_job j ON j.id=s.session_lineage_id WHERE s.attempt_id=$1`,
        [a.attempt],
      )
      assert.deepEqual(rows, [{ session_state: 'running', current_attempt_id: a.attempt }])
      const before = await stored(fixture, a.job)
      assert.isFalse(await eligible(fixture, batchId, a.job))
      assert.strictEqual(await send(randomUUID()), 'session_not_reading')
      assert.strictEqual(await send(key), receipt)
      assert.strictEqual(await send(key, '?receipt_only=true'), receipt)
      assert.deepEqual(await stored(fixture, a.job), before)
    })
  })

  test('a queued session a regroup superseded takes nothing new, though its job still names it', async () => {
    await withSessions(async ({ fixture, capture }) => {
      const queued = await lotSession(fixture, capture, capture.packetA, {
        state: 'queued',
        stage: 'images',
      })
      const send = sender(fixture, capture.batch.id, queued)
      const key = randomUUID()
      const receipt = await send(key)
      assert.isTrue(await eligible(fixture, capture.batch.id, queued.job))
      const regrouped = await transaction(fixture.db.pool, (client) =>
        lotRegrouped(client, capture.packetA.id),
      )
      assert.include(regrouped.superseded, queued.job)
      assert.isFalse(await eligible(fixture, capture.batch.id, queued.job))
      assert.strictEqual(await send(randomUUID()), 'session_not_reading')
      assert.strictEqual(await send(key), receipt)
    })
  })

  test('a finished session takes a message until its batch is archived, as Processing says', async () => {
    await withSessions(async ({ fixture, capture, a }) => {
      const batchId = capture.batch.id
      const send = sender(fixture, batchId, a)
      await fixture.db.pool.query(
        "UPDATE agent_session SET session_state='finished' WHERE attempt_id=$1",
        [a.attempt],
      )
      assert.isTrue(await eligible(fixture, batchId, a.job))
      assert.match(String(await send(randomUUID())), /^[0-9a-f-]{36}$/)

      await edit(fixture, batchId, { kind: 'batch', archived: true })
      assert.isFalse(await eligible(fixture, batchId, a.job))
      assert.strictEqual(await send(randomUUID()), 'batch_archived')
    })
  })

  test('asking for a receipt writes nothing when a sendable session has none', async () => {
    await withSessions(async ({ fixture, capture, a }) => {
      const send = sender(fixture, capture.batch.id, a)
      const before = await stored(fixture, a.job)
      assert.strictEqual(await send(randomUUID(), '?receipt_only=true'), 'message_not_committed')
      assert.deepEqual(await stored(fixture, a.job), before)
      assert.match(String(await send(randomUUID())), /^[0-9a-f-]{36}$/)
    })
  })

  test('an Ask goes only to a session its record leads to, at the revision it was read', async () => {
    await withSessions(async ({ fixture, capture, a }) => {
      const batchId = capture.batch.id
      const read = await recordsReader(
        fixture.api.pool,
        fixture.config,
        fixture.config,
        false,
      )(batchId)
      const about = (lotId: string) =>
        read.records.find(({ lot_ids }) => lot_ids.length === 1 && lot_ids[0] === lotId)!.key
      const send = sender(fixture, batchId, a)
      const query = (record: string, revision = read.revision) =>
        `?${new URLSearchParams({ record_key: record, capture_revision: revision })}`
      const mine = query(about(capture.packetA.id))

      assert.strictEqual(
        await send(randomUUID(), query(about(capture.packetB.id))),
        'ask_source_changed',
      )
      assert.strictEqual(await send(randomUUID(), query('part:gone')), 'ask_source_changed')
      assert.strictEqual(await send(randomUUID(), '?record_key=part:1'), 'invalid_ask_source')
      const key = randomUUID()
      const receipt = await send(key, mine)
      assert.match(String(receipt), /^[0-9a-f-]{36}$/)

      await edit(fixture, batchId, { kind: 'batch', title: 'Renamed since' })
      const moved = await captureRevision(fixture, batchId)
      assert.notStrictEqual(moved, read.revision)
      assert.strictEqual(await send(randomUUID(), mine), 'ask_source_changed')
      assert.strictEqual(await send(key, mine), receipt)
      // The source is part of what the key names.
      const other = query(about(capture.packetA.id), moved)
      assert.strictEqual(await send(key, other), 'idempotency_conflict')
      assert.strictEqual(await send(key), 'idempotency_conflict')
    })
  })
})
