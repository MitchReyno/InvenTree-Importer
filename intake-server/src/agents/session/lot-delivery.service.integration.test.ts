import { useSystemClock } from '#test/support/clocks.ts'
import { randomUUID } from 'node:crypto'
import { assert, describe, test, type TestContext } from 'vitest'
import type { RevisionChangeDto } from '@invimport/contracts'
import {
  queueSessionResume,
  runSessionTurn,
  syntheticSessionDriver,
  type SessionDriver,
} from '#/agents/session/session-runner.service.ts'
import { submitSessionInbox } from '#/agents/tools/inbox.service.ts'
import { transaction } from '#/db/database.ts'
import { notifyRevision } from '#/processing/currentness.service.ts'

import { formedBatch, type Batch } from '#test/support/lot-pipeline.ts'
import { result, tools } from '#test/support/stage-outputs.ts'
import { running } from '#test/support/stage-sessions.ts'
import { ageNotices, publishFacts } from '#test/support/value-notices.ts'
import { readContinuations, viewKey } from './continuation.service.ts'
import { selectPendingGroups, selectPendingLineages } from './session-reads.repository.ts'
import { edit } from '#test/support/batch-routes.ts'
import { ledLot } from '#test/support/lead-facts.ts'

useSystemClock()

/** A session on a lineage: the lead, or the Research group holding the LED lot. */
interface Session {
  attemptId: string
  jobId: string
  /** The lineage the wake sweep names: the job's own, or its group's. */
  wakes: string
}

async function finished(batch: Batch, session: Session) {
  await batch.fixture.db.pool.query(
    "UPDATE agent_session SET session_state='finished' WHERE attempt_id=$1",
    [session.attemptId],
  )
}

/** Whether the wake sweep reads the session as having something to do. */
async function swept(batch: Batch, session: Session) {
  const { pool } = batch.fixture.runner
  const { actorId, targetId, targetContextId } = batch.fixture.config
  const lineages = await selectPendingLineages(pool, batch.fixture.config, 20)
  const groups = await selectPendingGroups(pool, actorId, targetId, targetContextId)
  return (
    lineages.some((row) => row.lineageId === session.wakes) ||
    groups.rows.some((row) => row.attempt_id === session.attemptId)
  )
}

/** Whether a wake queues the session, leaving it as it was. */
async function queues(batch: Batch, session: Session) {
  const queued = await transaction(batch.fixture.runner.pool, (client) =>
    queueSessionResume(client, session.wakes),
  )
  if (queued) {
    await finished(batch, session)
  }
  return queued !== undefined
}

const continuation = async (batch: Batch, session: Session) => {
  const view = { attemptId: session.attemptId, jobId: session.jobId }
  const read = await transaction(batch.fixture.runner.pool, (client) =>
    readContinuations(client, batch.fixture.config, [view]),
  )
  return read.get(viewKey(view))
}

const SETTLING = { action: 'queued', needs: [], waits_for: ['notices_settling'] }

async function assertAsleep(batch: Batch, session: Session) {
  assert.strictEqual(await swept(batch, session), false, 'the sweep reads it as pending')
  assert.strictEqual(await queues(batch, session), false, 'a wake queued it')
  assert.deepEqual(await continuation(batch, session), SETTLING as never)
}

async function assertWoken(batch: Batch, session: Session) {
  assert.strictEqual(await swept(batch, session), true, 'the sweep passed it over')
  assert.strictEqual(await queues(batch, session), true, 'no wake queued it')
}

/** The lead, finished, that counted the LED lot at 500. */
async function finishedLead(t: TestContext, options: Parameters<typeof formedBatch>[1] = {}) {
  const batch = await formedBatch(t, { ...options })
  const led = await ledLot(batch)
  await publishFacts(batch, led, { quantity: '500' })
  const session = { attemptId: batch.leadAttempt, jobId: batch.leadJob, wakes: batch.leadJob }
  // Whatever forming the batch left on its inbox is read, so only the notices below are pending.
  await batch.fixture.db.pool.query(
    `INSERT INTO agent_session_cursor(session_lineage_id,acked_seq)
     SELECT $1, max(seq) FROM agent_session_inbox WHERE session_lineage_id=$1 HAVING max(seq) > 0
     ON CONFLICT (session_lineage_id) DO UPDATE SET acked_seq=excluded.acked_seq`,
    [batch.leadJob],
  )
  await finished(batch, session)
  const override = (value: string) =>
    edit(batch.fixture, batch.batchId, {
      kind: 'lot',
      id: led.lot.id,
      quantity: { mode: 'set', value },
    })
  return { batch, led, session, override }
}

const notify = (batch: Batch, lineageId: string, key: string, change: RevisionChangeDto) =>
  transaction(batch.fixture.api.pool, (client) =>
    notifyRevision(
      client,
      lineageId,
      key,
      { fields: ['quantity'], reason: 'A value changed.', changes: [change] },
      { origin: { by: 'operator' }, briefRevision: '1' },
    ),
  )

describe('value notices and an idle session', () => {
  test('an override wakes a finished session once the edits have settled', async (t) => {
    const { batch, session, override } = await finishedLead(t)
    await override('480')
    await assertAsleep(batch, session)
    // Half a minute inside each limit, so a slow machine can't cross it.
    await ageNotices(batch, session.jobId, 30)
    await assertAsleep(batch, session)
    await ageNotices(batch, session.jobId, 31)
    // Another edit starts the wait again.
    await override('479')
    await assertAsleep(batch, session)
    await ageNotices(batch, session.jobId, 61)
    await assertWoken(batch, session)
  })

  test('edits that never pause wake it once the first has waited its longest', async (t) => {
    const { batch, session, override } = await finishedLead(t)
    await override('480')
    await ageNotices(batch, session.jobId, 270)
    await override('479')
    await assertAsleep(batch, session)
    // The first is past the longest wait, and the second not yet quiet.
    await ageNotices(batch, session.jobId, 31)
    await assertWoken(batch, session)
  })

  test('a chat beside a young notice wakes it at once', async (t) => {
    const { batch, session, override } = await finishedLead(t)
    await override('480')
    await submitSessionInbox(batch.fixture.api.pool, {
      binding: batch.fixture.config,
      lineageId: session.jobId,
      actorId: batch.fixture.config.actorId,
      idempotencyKey: randomUUID(),
      kind: 'chat',
      payload: { text: 'Look again.' },
    })
    await assertWoken(batch, session)
  })

  test('a notice’s key decides, not what its changes are', async (t) => {
    const { batch, led, session } = await finishedLead(t)
    const stale: RevisionChangeDto = {
      kind: 'proposal',
      proposal_id: randomUUID(),
      proposal_kind: 'research/1',
      state: 'stale',
      reason: 'source_superseded',
    }
    const key = `value:${randomUUID()}:1:${session.jobId}`
    await notify(batch, session.jobId, `${key}:part2`, stale)
    await assertAsleep(batch, session)
    await notify(batch, session.jobId, `other:${key}`, {
      kind: 'value',
      lot_id: led.lot.id,
      field: 'quantity',
      to: '480',
      ref: 'a'.repeat(64),
    })
    await assertWoken(batch, session)
  })

  test('a tool result counts a young notice, and a turn ending with one isn’t queued again', async (t) => {
    const { batch, session, override } = await finishedLead(t)
    const lead = await running(batch.fixture, session.attemptId)
    await override('480')
    const read = await result(tools(batch).read_batch(lead, {}))
    assert.strictEqual(read.pending_inbox, 1)
    // The next turn takes that item; another edit lands after its last tool call.
    await batch.fixture.db.pool.query(
      "UPDATE agent_session SET session_state='queued' WHERE attempt_id=$1",
      [session.attemptId],
    )
    const driver: SessionDriver = async (turn, context) => {
      const outcome = await syntheticSessionDriver(turn, context)
      await override('479')
      return outcome
    }
    const deps = { ...batch.deps, drivers: { 'synthetic-session/1': driver } }
    const settled = await runSessionTurn(deps, session.attemptId, new AbortController().signal)
    assert.strictEqual(settled, 'finished')
    assert.deepEqual(await continuation(batch, session), SETTLING as never)
    await ageNotices(batch, session.jobId, 61)
    await assertWoken(batch, session)
  })

  describe('a group holding two lots', () => {
    /** The finished group, with a notice on each lot's lineage, aged as given. */
    async function told(t: TestContext) {
      const { batch } = await finishedLead(t, { lotsPerSession: { research: 2, images: 2 } })
      const { pool } = batch.fixture.db
      const lots = [await batch.lot('led 0603 red'), await batch.lot('16 mhz crystal')]
      const held = []
      for (const lot of lots) {
        held.push((await batch.successors(lot.id)).find((row) => row.stage === 'research')!)
      }
      const [first, second] = held
      assert.strictEqual(first.attempt_id, second.attempt_id, 'one group holds both lots')
      const group = await pool.query<{ lineage_id: string }>(
        'SELECT lineage_id FROM processing_lot_group WHERE attempt_id=$1',
        [first.attempt_id],
      )
      const session = {
        attemptId: first.attempt_id,
        jobId: first.job_id,
        wakes: group.rows[0].lineage_id,
      }
      await running(batch.fixture, session.attemptId)
      await finished(batch, session)
      for (const [index, { job_id: jobId }] of held.entries()) {
        await notify(batch, jobId, `value:${randomUUID()}:1:${jobId}`, {
          kind: 'value',
          lot_id: lots[index].id,
          field: 'quantity',
          to: '480',
          ref: 'a'.repeat(64),
        })
      }
      return { batch, session, jobs: held.map((row) => row.job_id) }
    }

    /** Asleep, though the sweep may still pass it to the wake, which decides. */
    const assertParked = async (batch: Batch, session: Session) => {
      assert.strictEqual(await queues(batch, session), false, 'a wake queued it')
      assert.deepEqual(await continuation(batch, session), SETTLING as never)
    }

    test('sleeps until the newest notice on any of them has settled', async (t) => {
      const { batch, session, jobs } = await told(t)
      await assertAsleep(batch, session)
      await ageNotices(batch, jobs[0], 61)
      await assertParked(batch, session)
      await ageNotices(batch, jobs[1], 61)
      await assertWoken(batch, session)
    })

    test('wakes once one lot’s has waited its longest, whatever follows on the other', async (t) => {
      const { batch, session, jobs } = await told(t)
      await ageNotices(batch, jobs[1], 270)
      await assertParked(batch, session)
      await ageNotices(batch, jobs[1], 31)
      await assertWoken(batch, session)
    })
  })

  test('a notice settles from when it was written, not when its transaction began', async (t) => {
    const { batch, led, session } = await finishedLead(t)
    const key = `override:${randomUUID()}:${session.jobId}`
    const began = await transaction(batch.fixture.api.pool, async (client) => {
      const { rows } = await client.query<{ now: Date }>('SELECT now(), pg_sleep(0.2)')
      await notifyRevision(
        client,
        session.jobId,
        key,
        {
          fields: ['quantity'],
          reason: 'A value changed.',
          changes: [
            {
              kind: 'value',
              lot_id: led.lot.id,
              field: 'quantity',
              to: '480',
              ref: 'a'.repeat(64),
            },
          ],
        },
        { origin: { by: 'operator' }, briefRevision: '1' },
      )
      return rows[0].now
    })
    const [{ created_at: written }] = (
      await batch.fixture.db.pool.query<{ created_at: Date }>(
        'SELECT created_at FROM agent_session_inbox WHERE idempotency_key=$1',
        [key],
      )
    ).rows
    assert.isAtLeast(written.getTime() - began.getTime(), 200)
  })

  test('a finished group waits for a notice on a lot it holds', async (t) => {
    const { batch, led } = await finishedLead(t)
    const research = (await batch.successors(led.lot.id)).find((row) => row.stage === 'research')!
    const group = await batch.fixture.db.pool.query<{ lineage_id: string }>(
      'SELECT lineage_id FROM processing_lot_group WHERE attempt_id=$1',
      [research.attempt_id],
    )
    const session = {
      attemptId: research.attempt_id,
      jobId: research.job_id,
      wakes: group.rows[0].lineage_id,
    }
    await running(batch.fixture, session.attemptId)
    await finished(batch, session)
    await notify(batch, session.jobId, `value:${randomUUID()}:1:${session.jobId}`, {
      kind: 'value',
      lot_id: led.lot.id,
      field: 'quantity',
      to: '480',
      ref: 'a'.repeat(64),
    })
    await assertAsleep(batch, session)
    await ageNotices(batch, session.jobId, 61)
    await assertWoken(batch, session)
  })
})
