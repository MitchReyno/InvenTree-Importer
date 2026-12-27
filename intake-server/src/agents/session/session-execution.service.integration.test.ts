import { assert, test, describe } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { requeueLot, running } from '#test/support/stage-sessions.ts'
import { runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { wakePendingSessions } from '#/agents/session/session-execution.service.ts'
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
})
