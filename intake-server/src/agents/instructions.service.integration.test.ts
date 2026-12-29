import { useSystemClock } from '#test/support/clocks.ts'
import { receiptAttempts, inputOf } from '#test/support/stage-sessions.ts'
import { assert, test, describe } from 'vitest'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { transaction } from '#/db/database.ts'
import { lockInboxBatch, pendingSessionInbox, readSessionInbox } from './tools/inbox.service.ts'
import { deliverMissingInstructions } from './instructions.service.ts'
import { replaceSession } from '#/processing/sessions/session-replacement.service.ts'
import {
  stageInput,
  inlineEntries,
  ofKind,
  successorOf,
  groupedInstructions,
  historyInstructions,
  pendingInstructions,
} from '#test/support/stage-briefs.ts'
import { snapshotOf } from '#test/support/batch-routes.ts'

useSystemClock()

describe('a retired group’s instruction', () => {
  test('ungrouping withdraws a group’s unread instruction from /7 sessions and replacements skip it', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId } = batch
    const { row } = await successorOf(batch, 'led 0603 red', 'research')
    const { ungroup } = await groupedInstructions(batch.fixture, batch.batchId)
    assert.deepEqual(await pendingInstructions(fixture, row.job_id), [
      'Count every reel',
      'Keep the shelf together',
    ])
    await ungroup()
    // Withdrawn: not given, and it wakes nothing.
    assert.deepEqual(await pendingInstructions(fixture, row.job_id), ['Count every reel'])
    const pending = await transaction(fixture.runner.pool, (client) =>
      pendingSessionInbox(client, row.job_id, row.attempt_id),
    )
    assert.strictEqual(pending, 1)
    // The relay sweep doesn't give it back, and the history doesn't show it.
    await deliverMissingInstructions(fixture.runner.pool, fixture.config)
    assert.deepEqual(await pendingInstructions(fixture, row.job_id), ['Count every reel'])
    assert.deepEqual(await historyInstructions(fixture, batchId, row.job_id), ['Count every reel'])

    // A replacement starts a new conversation without it, and its brief leaves it out too.
    await fixture.db.pool.query("UPDATE processing_attempt SET state='failed' WHERE id=$1", [
      row.attempt_id,
    ])
    await fixture.db.pool.query(
      "UPDATE agent_session SET session_state='failed' WHERE attempt_id=$1",
      [row.attempt_id],
    )
    const job = await fixture.db.pool.query<{ revision: string }>(
      'SELECT revision::text FROM processing_job WHERE id=$1',
      [row.job_id],
    )
    const receipt = (await replaceSession(
      fixture.api.pool,
      fixture.config,
      batchId,
      row.job_id,
      'r',
      {
        expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
        expected_revision: job.rows[0].revision,
        attempt_id: row.attempt_id,
      },
    )) as { attempt_ids: string[]; job_ids: string[] }
    receipt.attempt_ids = await receiptAttempts(fixture, receipt)
    // The new group inherits exactly one unread copy on the lot's lineage.
    assert.deepEqual(await pendingInstructions(fixture, row.job_id), ['Count every reel'])
    const replaced = stageInput((await inputOf(fixture, receipt.attempt_ids[0])).manifest)
    assert.deepEqual(
      ofKind(inlineEntries(replaced), 'instruction').map((entry) => entry.text),
      ['Count every reel'],
    )
  })

  test('an instruction given to a /7 session before the ungroup isn’t withdrawn, though not yet acknowledged', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId } = batch
    const { row } = await successorOf(batch, 'led 0603 red', 'research')
    const { ungroup } = await groupedInstructions(batch.fixture, batch.batchId)
    // `read_inbox` returns both; the session acknowledges them only on its next read.
    const given = await transaction(fixture.runner.pool, async (client) => {
      await lockInboxBatch(client, row.job_id)
      return (await readSessionInbox(client, row.job_id, row.attempt_id, 0n)).items
    })
    assert.deepEqual(
      given
        .filter((item) => item.kind === 'instruction')
        .map((item) => (item.payload as { text: string }).text)
        .sort(),
      ['Count every reel', 'Keep the shelf together'],
    )
    await ungroup()
    assert.deepEqual(await pendingInstructions(fixture, row.job_id), [
      'Count every reel',
      'Keep the shelf together',
    ])
    assert.deepEqual(await historyInstructions(fixture, batchId, row.job_id), [
      'Count every reel',
      'Keep the shelf together',
    ])
  })

  describe('an instruction across an ungroup and a replacement', () => {
    test('a replacement isn’t given a retired group’s instruction its predecessor was given but never acknowledged', async (t) => {
      const batch = await formedBatch(t)
      const { fixture, batchId } = batch
      const { row } = await successorOf(batch, 'led 0603 red', 'research')
      const { ungroup } = await groupedInstructions(batch.fixture, batch.batchId)
      await transaction(fixture.runner.pool, async (client) => {
        await lockInboxBatch(client, row.job_id)
        await readSessionInbox(client, row.job_id, row.attempt_id, 0n)
      })
      await ungroup()
      await fixture.db.pool.query("UPDATE processing_attempt SET state='failed' WHERE id=$1", [
        row.attempt_id,
      ])
      await fixture.db.pool.query(
        "UPDATE agent_session SET session_state='failed' WHERE attempt_id=$1",
        [row.attempt_id],
      )
      const job = await fixture.db.pool.query<{ revision: string }>(
        'SELECT revision::text FROM processing_job WHERE id=$1',
        [row.job_id],
      )
      await replaceSession(fixture.api.pool, fixture.config, batchId, row.job_id, 'given', {
        expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
        expected_revision: job.rows[0].revision,
        attempt_id: row.attempt_id,
      })
      // The new group inherits the pending batch instruction once. The history also retains
      // the retired group instruction already given to the previous session.
      assert.deepEqual(await pendingInstructions(fixture, row.job_id), ['Count every reel'])
      assert.deepEqual(await historyInstructions(fixture, batchId, row.job_id), [
        'Count every reel',
        'Keep the shelf together',
      ])
    })
  })
})
