import { assert, test, describe } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { requeueLot, running } from '#test/support/stage-sessions.ts'
import { runSessionTurn } from './session-runner.service.ts'
import { wakePendingSessions } from './session-execution.service.ts'
import { applyPendingIdentityWork } from '#/processing/match/identity-work.service.ts'
import {
  UNKNOWN,
  matchOf,
  openQuestion,
  research,
  wake,
  readGroupPage,
  acknowledgePage,
  amendment,
  propose,
  identifying,
} from '#test/support/identify-lots.ts'
import { submitSessionInbox } from '#/agents/tools/inbox.service.ts'
import { inputOf, stageJob } from '#test/support/stage-outputs.ts'

useSystemClock()

describe('waking sessions Match holds', () => {
  test('the wake sweep passes over sessions Match holds and wakes the runnable ones behind them', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const crystal = await batch.lot('16 mhz crystal')
    const led = await batch.lot('led 0603 red')
    const held = (await batch.successors(crystal.id)).map((row) => row.attempt_id)
    const runnable = (await batch.successors(led.id)).map((row) => row.attempt_id)
    // The crystal's sessions are the oldest; a pending search holds them.
    await fixture.db.pool.query(
      `UPDATE agent_session SET queued_since=queued_since - interval '1 hour' WHERE attempt_id=ANY($1)`,
      [held],
    )
    const checked = await fixture.http(`/batches/${batchId}/match/checks`, {
      lot_ids: [crystal.id],
    })
    assert.strictEqual(checked.status, 202, JSON.stringify(checked.value))
    // Every original command workflow has ended without claiming, so each queued session is due.
    const enqueued: string[] = []
    const scheduler = {
      getWorkflow: async (workflowId: string) =>
        workflowId.startsWith('resume:') ? undefined : { status: 'SUCCESS' },
      enqueue: async (options: { workflowID: string }) => {
        enqueued.push(options.workflowID)
      },
    }
    await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler as never)
    const woken = enqueued.map((workflowId) => workflowId.split(':')[1])
    assert.deepEqual(
      woken.filter((attemptId) => held.includes(attemptId)),
      [],
    )
    assert.deepEqual(
      [...woken.filter((attemptId) => runnable.includes(attemptId))].sort(),
      [...runnable].sort(),
    )
  })

  test('a worker never starts /7 work queued before Match, and the wake sweep passes over it', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, deps } = batch
    // A batch with no lead: its lot was never searched, and its Research was queued without Match.
    const capture = await fixture.seedCapture()
    const lot = capture.packetA
    const sealed = { outcome: null, mode: { stage: 'research' as const, mode: 'full' as const } }
    const attempt = await requeueLot(fixture, capture.batch.id, lot.id, 'research', sealed, [])
    assert.strictEqual(await runSessionTurn(deps, attempt, new AbortController().signal), 'queued')
    const held = await fixture.db.pool.query<{ state: string; turn_count: string }>(
      'SELECT a.state, s.turn_count::text FROM processing_attempt a JOIN agent_session s ON s.attempt_id=a.id WHERE a.id=$1',
      [attempt],
    )
    assert.deepEqual(held.rows[0], { state: 'queued', turn_count: '0' })
    const enqueued: string[] = []
    const scheduler = {
      getWorkflow: async (workflowId: string) =>
        workflowId.startsWith('resume:') ? undefined : { status: 'SUCCESS' },
      enqueue: async (options: { workflowID: string }) => {
        enqueued.push(options.workflowID)
      },
    }
    await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler as never)
    assert.strictEqual(
      enqueued.some((workflowId) => workflowId.includes(attempt)),
      false,
    )
  })

  describe('waking a lot in identify mode', () => {
    test('a session that acknowledged its mode and then crashed is woken to continue', async (t) => {
      const { fixture, batchId, lot } = await identifying(t, UNKNOWN)
      const session = await research(fixture, lot.id)
      const token = await running(fixture, session.attemptId)
      const unresolved = await propose(
        fixture,
        token,
        amendment(session.input, { resolution: 'unresolved', tried: ['Read the label.'] }),
      )
      assert.strictEqual(unresolved.ok, true, JSON.stringify(unresolved))
      await applyPendingIdentityWork(fixture.writer.pool, fixture.config)
      const question = openQuestion(await matchOf(fixture, batchId), lot.id)!
      const answered = await fixture.http(
        `/batches/${batchId}/match/questions/${question.id}/answers`,
        {
          expected_question_revision: question.revision,
          steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'new_part' } }],
        },
      )
      assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
      // The session acknowledges everything through read_inbox, then its worker dies mid-turn.
      await acknowledgePage(fixture, token, await readGroupPage(fixture, token))
      await fixture.db.pool.query(
        "UPDATE agent_session SET session_state='interrupted' WHERE attempt_id=$1",
        [session.attemptId],
      )
      // Nothing is left in its inbox, but the mode it applied is owed a turn.
      await wake(fixture)
      const state = await fixture.db.pool.query<{ session_state: string }>(
        'SELECT session_state FROM agent_session WHERE attempt_id=$1',
        [session.attemptId],
      )
      assert.strictEqual(state.rows[0].session_state, 'queued')
    })
  })

  describe('a successor whose identity moved on', () => {
    test('a /7 successor that has run waits, rather than resumes, once its identity no longer matches Capture', async (t) => {
      const batch = await formedBatch(t, { stageInputs: true })
      const { fixture } = batch
      const crystal = await batch.lot('16 mhz crystal')
      const research = await stageJob(batch, '16 mhz crystal', 'research')
      assert.strictEqual(
        await runSessionTurn(batch.deps, research.attemptId, new AbortController().signal),
        // The synthetic Research asks about the count and waits for the answer.
        'waiting_input',
      )
      await fixture.db.pool.query(
        `UPDATE capture_evidence_observation SET readings=jsonb_set(readings, '{markings}', '["corrected"]'), revision=revision+1 WHERE id=$1`,
        [crystal.evidence_observation_ids![0]],
      )
      // Match also holds this member. The wake sweep must still dispatch its one repair,
      // without granting a provider turn or giving that repair a place ahead of runnable work.
      await fixture.db.pool.query("UPDATE processing_match SET state='held' WHERE lot_id=$1", [
        crystal.id,
      ])
      // Operator chat wakes it.
      await submitSessionInbox(fixture.api.pool, {
        binding: fixture.config,
        lineageId: research.jobId,
        actorId: fixture.config.actorId,
        idempotencyKey: 'chat-after-correction',
        kind: 'chat',
        payload: { text: 'Read it again.' },
      })
      const dispatched: string[] = []
      const sweep = () =>
        wakePendingSessions(fixture.runner.pool, fixture.config, {
          getWorkflow: async () => null,
          enqueue: async (_options: unknown, attemptId: string) => {
            dispatched.push(attemptId)
          },
        } as never)
      await sweep()
      assert.ok(dispatched.includes(research.attemptId))

      const turns = async () =>
        (
          await fixture.db.pool.query<{ turns: string }>(
            'SELECT turn_count::text AS turns FROM agent_session WHERE attempt_id=$1',
            [research.attemptId],
          )
        ).rows[0].turns
      const before = await turns()
      const events = async () =>
        (
          await fixture.db.pool.query<{ count: string }>(
            `SELECT count(*)::text FROM ui_event e JOIN capture_batch b ON b.stream_id=e.stream_id
         WHERE b.id=$1`,
            [batch.batchId],
          )
        ).rows[0].count
      const repairDeps = {
        ...batch.deps,
        turnCapacity: () => assert.fail('a parked repair requested a slot'),
      }
      const eventsBefore = Number(await events())
      // It stays queued, without a turn, until the lead's next identity releases it; the repair is
      // published once, and refusing again publishes nothing.
      assert.strictEqual(
        await runSessionTurn(repairDeps, research.attemptId, new AbortController().signal),
        'queued',
      )
      assert.strictEqual(await turns(), before)
      const eventsAfter = Number(await events())
      assert.ok(eventsAfter > eventsBefore)
      assert.strictEqual(
        await runSessionTurn(repairDeps, research.attemptId, new AbortController().signal),
        'queued',
      )
      assert.strictEqual(Number(await events()), eventsAfter)
      dispatched.length = 0
      await sweep()
      assert.strictEqual(dispatched.includes(research.attemptId), false)
      const [identityId] = (await inputOf(fixture, research.attemptId)).manifest.pinned_proposal_ids
      const stale = await fixture.db.pool.query(
        'SELECT 1 FROM processing_proposal_stale WHERE proposal_id=$1',
        [identityId],
      )
      assert.strictEqual(stale.rowCount, 1)
    })
  })
})
