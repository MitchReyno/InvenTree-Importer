import { randomUUID } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import { transaction } from '#/db/database.ts'
import { notifyRevision } from '#/processing/currentness.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { ageNotices } from '#test/support/value-notices.ts'
import {
  selectLaneItems,
  selectLanePendingCount,
  selectWithdrawnOnly,
} from './group-lanes.repository.ts'

useSystemClock()

describe('group-lanes.repository', () => {
  test('a young value notice counts as pending and not as waking, and settles', async (t) => {
    const batch = await formedBatch(t)
    const { pool } = batch.fixture.db
    const latest = await pool.query<{ seq: string }>(
      'SELECT coalesce(max(seq),0)::text AS seq FROM agent_session_inbox WHERE session_lineage_id=$1',
      [batch.leadJob],
    )
    await pool.query(
      `INSERT INTO agent_session_cursor(session_lineage_id,acked_seq) VALUES($1,$2)
       ON CONFLICT(session_lineage_id) DO UPDATE SET acked_seq=excluded.acked_seq`,
      [batch.leadJob, latest.rows[0].seq],
    )
    const lane = {
      reader: batch.leadAttempt,
      groupId: randomUUID(),
      lineageId: batch.leadJob,
      controls: false,
      ackedSeq: BigInt(latest.rows[0].seq),
      groupLane: false,
    }
    const change = {
      kind: 'value' as const,
      lot_id: (await batch.lot('led 0603 red')).id,
      field: 'quantity' as const,
      to: '480',
      ref: 'a'.repeat(64),
    }
    const notify = (key: string) =>
      transaction(batch.fixture.api.pool, (client) =>
        notifyRevision(
          client,
          batch.leadJob,
          key,
          { fields: ['quantity'], reason: 'A value changed.', changes: [change] },
          { origin: { by: 'operator' }, briefRevision: '1' },
        ),
      )
    const read = () =>
      transaction(batch.fixture.runner.pool, async (client) => ({
        ...(await selectLanePendingCount(client, lane, [batch.leadJob]))[0],
        items: (await selectLaneItems(client, lane, 10)).length,
        withdrawn:
          (await selectWithdrawnOnly(client, batch.leadJob, batch.leadAttempt)).rows[0]
            .withdrawn === true,
      }))

    await notify(`value:${randomUUID()}`)
    assert.deepEqual(await read(), {
      pending: 1,
      waking: 0,
      settling: 1,
      items: 1,
      withdrawn: false,
    })

    // An item taken back leaves nothing to wake for, whatever is still settling beside it.
    const key = `other:${randomUUID()}`
    await notify(key)
    assert.deepEqual(await read(), {
      pending: 2,
      waking: 1,
      settling: 1,
      items: 2,
      withdrawn: false,
    })
    await pool.query(
      `INSERT INTO agent_session_inbox_withdrawal(item_id)
       SELECT id FROM agent_session_inbox WHERE idempotency_key=$1`,
      [key],
    )
    assert.deepEqual(await read(), {
      pending: 1,
      waking: 0,
      settling: 1,
      items: 1,
      withdrawn: true,
    })

    await ageNotices(batch, batch.leadJob, 61)
    assert.deepEqual(await read(), {
      pending: 1,
      waking: 1,
      settling: 1,
      items: 1,
      withdrawn: false,
    })

    // A hold only says to stop work, so it wakes no one.
    await notify(`identity_hold:${randomUUID()}:1:stale`)
    assert.deepEqual(await read(), {
      pending: 2,
      waking: 1,
      settling: 1,
      items: 2,
      withdrawn: false,
    })
  })
})
