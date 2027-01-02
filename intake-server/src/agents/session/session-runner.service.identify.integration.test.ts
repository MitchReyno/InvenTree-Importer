import { useSystemClock } from '#test/support/clocks.ts'
import { randomUUID } from 'node:crypto'
import { assert, test, describe } from 'vitest'
import { applyPendingIdentityWork } from '#/processing/match/identity-work.service.ts'
import { submitSessionInbox } from '#/agents/tools/inbox.service.ts'
import { runSessionTurn } from './session-runner.service.ts'
import type { SessionTurn } from './session-adapters.ts'
import { settleMatch } from '#test/support/lot-pipeline.ts'
import { running } from '#test/support/stage-sessions.ts'
import {
  UNKNOWN,
  fakeReader,
  stages,
  research,
  wake,
  readGroupPage,
  acknowledgePage,
  amendment,
  propose,
  identifying,
} from '#test/support/identify-lots.ts'
import { matchOf, openQuestion } from '#test/support/batch-routes.ts'
import { REEL } from '#test/support/known-parts.ts'

useSystemClock()

describe('running a lot in identify mode', () => {
  test('a held identify lot’s chat stays pending, and a second identity change before the resume holds it', async (t) => {
    const { batch, fixture, batchId, lot } = await identifying(t, REEL)
    const session = await research(fixture, lot.id)
    const parked = await runSessionTurn(batch.deps, session.attemptId, new AbortController().signal)
    const sessionState = async () =>
      (
        await fixture.db.pool.query<{ state: string }>(
          'SELECT session_state AS state FROM agent_session WHERE attempt_id=$1',
          [session.attemptId],
        )
      ).rows[0].state
    // While the amendment waits, a message is pending on the lot.
    await submitSessionInbox(fixture.api.pool, {
      binding: fixture.config,
      batchId,
      lineageId: session.jobId,
      actorId: fixture.config.actorId,
      idempotencyKey: `chat:${randomUUID()}`,
      kind: 'chat',
      payload: { text: 'Is it the W variant?' },
    })
    await wake(fixture)
    // The chat alone doesn't run a turn: the lot waits for Match.
    assert.strictEqual(await sessionState(), parked)
    assert.notStrictEqual(parked, 'queued')
    await applyPendingIdentityWork(fixture.writer.pool, fixture.config)
    const reader = await fakeReader(t, fixture)
    assert.deepEqual(await settleMatch(fixture, reader), ['clear'])
    await wake(fixture)
    // Before the session resumes, Check again on a changed binding requests another search.
    const checked = await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [lot.id] })
    assert.strictEqual(checked.status, 202, JSON.stringify(checked.value))
    assert.strictEqual(
      await runSessionTurn(batch.deps, session.attemptId, new AbortController().signal),
      'queued',
    )
    assert.deepEqual(await settleMatch(fixture, reader), ['keep'])
    await wake(fixture)
    // Now it resumes, with the chat delivered and its mode applied.
    assert.notStrictEqual(
      await runSessionTurn(batch.deps, session.attemptId, new AbortController().signal),
      'queued',
    )
  })

  test('a turn Match stops holding between its claim and its dispatch is put back unsent', async (t) => {
    const { batch, fixture, batchId, lot } = await identifying(t, REEL)
    const reader = await fakeReader(t, fixture)
    const session = await research(fixture, lot.id)
    await runSessionTurn(batch.deps, session.attemptId, new AbortController().signal)
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'merged',
    ])
    assert.deepEqual(await settleMatch(fixture, reader), ['clear'])
    const images = (await stages(fixture, lot.id)).find((row) => row.stage === 'images')!
    // The lot's identity moves on as Images is claimed, after the claim's own gate passed.
    await fixture.db.pool.query(`
    CREATE FUNCTION identity_moves_on_claim() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
    BEGIN
      IF NEW.session_state = 'running' AND OLD.session_state <> 'running' THEN
        UPDATE public.processing_match SET identity_revision = identity_revision + 1
        WHERE lot_id = '${lot.id}';
      END IF;
      RETURN NEW;
    END $$`)
    await fixture.db.pool.query(
      `CREATE TRIGGER identity_moves AFTER UPDATE ON public.agent_session FOR EACH ROW
     WHEN (NEW.attempt_id = '${images.attemptId}') EXECUTE FUNCTION identity_moves_on_claim()`,
    )
    let dispatched = 0
    const deps = {
      ...batch.deps,
      drivers: { [images.input.profile_id]: async () => void dispatched++ },
    }
    const settled = await runSessionTurn(deps, images.attemptId, new AbortController().signal)
    assert.strictEqual(dispatched, 0)
    assert.strictEqual(settled, 'queued')
    const row = await fixture.db.pool.query<{ session_state: string; turn_count: string }>(
      'SELECT session_state, turn_count FROM agent_session WHERE attempt_id=$1',
      [images.attemptId],
    )
    assert.deepEqual(row.rows[0], { session_state: 'queued', turn_count: '0' })
    assert.ok(batchId)
  })

  test('a turn that started but never ran keeps its acknowledged mode owed', async (t) => {
    const { batch, fixture, batchId, lot } = await identifying(t, UNKNOWN)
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
    await fixture.http(`/batches/${batchId}/match/questions/${question.id}/answers`, {
      expected_question_revision: question.revision,
      steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'new_part' } }],
    })
    await acknowledgePage(fixture, token, await readGroupPage(fixture, token))
    await fixture.db.pool.query(
      "UPDATE agent_session SET session_state='queued' WHERE attempt_id=$1",
      [session.attemptId],
    )
    // The provider reports the turn started, then dies before it was sent, as Codex can.
    const deps = {
      ...batch.deps,
      drivers: {
        [session.input.profile_id]: async (turn: SessionTurn) => {
          await turn.onStarted({ providerSessionId: 'thread-1', actualModel: 'model' })
          throw new Error('worker died before turn/start')
        },
      },
    }
    await runSessionTurn(deps, session.attemptId, new AbortController().signal)
    const owed = await fixture.db.pool.query<{ continued: boolean }>(
      'SELECT continued FROM processing_attempt_mode WHERE attempt_id=$1 AND applied',
      [session.attemptId],
    )
    assert.deepEqual(
      owed.rows.map((row) => row.continued),
      [false],
    )
  })
})
