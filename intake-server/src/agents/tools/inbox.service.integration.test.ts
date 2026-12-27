import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import {
  choiceStep,
  ask,
  question,
  answer,
  sessionChanges,
  ackLog,
  full,
} from '#test/support/answered-questions.ts'
import { call, withSessions } from '#test/support/session-questions.ts'

useSystemClock()

describe('acknowledging a steered turn’s items', () => {
  test('a steered turn acknowledges its delivered items, logs the advance and tells open readers', async () => {
    const { runSessionTurn } = await import('#/agents/session/session-runner.service.ts')
    await withSessions(async ({ fixture, capture, url, a }) => {
      const asked = await call(url, a.token, 'ask', ask(capture.packetA.id, [choiceStep]))
      await answer(fixture, capture, a, asked.id!, {
        schema_version: 'bench-intake-answer/2',
        steps: [{ step_id: 'labels', value: { kind: 'choice', option_id: 'verified' } }],
      })
      await fixture.db.pool.query(
        "UPDATE agent_session SET session_state='queued',turn_count=1 WHERE attempt_id=$1",
        [a.attempt],
      )
      await fixture.db.pool.query("UPDATE processing_attempt SET state='queued' WHERE id=$1", [
        a.attempt,
      ])
      // Settling moves the attempt and job, so the turn publishes Processing's hint.
      const before = await sessionChanges(fixture, capture.batch.id, 'processing_changed')
      const settled = await runSessionTurn(
        {
          pool: fixture.runner.pool,
          config: fixture.config,
          host: {
            codexExecutable: 'unused',
            claudeExecutable: 'unused',
            stateRoot: '/tmp',
            env: {},
          },
          toolUrl: url,
          drivers: {
            'synthetic-session/1': async (turn) => {
              for (let next = await turn.nextDelivery!(); next; next = await turn.nextDelivery!()) {
                turn.onDelivered!(next.seq)
              }
            },
          },
        },
        a.attempt,
        new AbortController().signal,
      )
      assert.notStrictEqual(settled, 'failed')
      assert.ok((await sessionChanges(fixture, capture.batch.id, 'processing_changed')) > before)
      const log = await ackLog(fixture, a.job)
      assert.strictEqual(log.length, 1)
      const read = full(await question(fixture, capture.batch.id, asked.id!))
      assert.deepEqual(read.values[0].text, 'Contents verified')
      assert.deepEqual(read.delivery, { state: 'read', read_at: log[0].acked_at.toISOString() })
    })
  })
})
