import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { manualFixture } from '#test/support/manual.ts'
import {
  attemptDispatch,
  dispatchRow,
  guardHolder,
  readRun,
  requestCancel,
  sentSince,
  startedDispatch,
  writer,
} from '#test/support/manual-dispatch.ts'
import { database } from '#/db/database.ts'
import { attemptManualDispatch } from './runner.service.ts'

useSystemClock()

// The runner's attempts that launch nothing: waits, a cancel while waiting, inspection of a claimed
// dispatch and refusals. `runner.service.functional.test.ts` has the attempts that apply.
describe('runner.service', () => {
  test('a refused writer leaves the dispatch queued with its reason, across a runner restart, with nothing sent', async () => {
    const fixture = await manualFixture()
    try {
      const dispatch = await startedDispatch(fixture)
      assert.deepEqual(
        await attemptDispatch(fixture, dispatch, writer('writer_identity_unreadable')),
        {
          kind: 'waiting',
          reason: 'writer_identity_unreadable',
        },
      )
      assert.deepEqual(await dispatchRow(fixture, dispatch.runId), {
        state: 'queued',
        safe_code: 'writer_identity_unreadable',
      })
      const shown = await readRun(fixture, dispatch.runId)
      assert.strictEqual(shown.state, 'queued')
      assert.strictEqual(shown.dispatch_state, 'queued')
      assert.strictEqual(shown.dispatch_waiting, 'writer_identity_unreadable')
      // A restarted runner: its own connections, the same retained dispatch.
      const restarted = database(fixture.runnerConfig.runnerDatabaseUrl)
      try {
        assert.deepEqual(
          await attemptDispatch(
            fixture,
            dispatch,
            writer('writer_identity_changed'),
            restarted.pool,
          ),
          { kind: 'waiting', reason: 'writer_identity_changed' },
        )
        assert.strictEqual(
          (await readRun(fixture, dispatch.runId)).dispatch_waiting,
          'writer_identity_changed',
        )
        const revision = (await readRun(fixture, dispatch.runId)).revision
        await attemptDispatch(fixture, dispatch, writer('writer_identity_changed'), restarted.pool)
        // The same reason again is not news: the run's revision stays put.
        assert.strictEqual((await readRun(fixture, dispatch.runId)).revision, revision)
      } finally {
        await restarted.close()
      }
      assert.deepEqual(await sentSince(fixture, dispatch), [])
    } finally {
      await fixture.dispose()
    }
  })

  test('a run cancelled while it waits settles, releases its source and sends nothing', async () => {
    const fixture = await manualFixture()
    try {
      const dispatch = await startedDispatch(fixture)
      assert.strictEqual(
        (await attemptDispatch(fixture, dispatch, writer('writer_identity_changed'))).kind,
        'waiting',
      )
      await requestCancel(fixture, dispatch.runId)
      assert.strictEqual(await guardHolder(fixture, dispatch.runId), 1)
      const settled = await attemptDispatch(fixture, dispatch, writer('writer_identity_changed'))
      assert.strictEqual(settled.kind, 'decided')
      assert.deepEqual(await dispatchRow(fixture, dispatch.runId), {
        state: 'finished',
        safe_code: null,
      })
      const shown = await readRun(fixture, dispatch.runId)
      assert.strictEqual(shown.state, 'settled_incomplete')
      assert.strictEqual(shown.dispatch_state, 'finished')
      assert.strictEqual(await guardHolder(fixture, dispatch.runId), 0)
      // The writer coming back later does not start it.
      assert.strictEqual((await attemptDispatch(fixture, dispatch, writer('ok'))).kind, 'decided')
      assert.deepEqual(await sentSince(fixture, dispatch), [])
    } finally {
      await fixture.dispose()
    }
  })

  test('a claimed dispatch only inspects when the writer changed after its check', async () => {
    const fixture = await manualFixture()
    try {
      const dispatch = await startedDispatch(fixture)
      // The runner claimed it, then stopped before apply sent anything; its next runner holds
      // another user's token.
      await fixture.db.pool.query("UPDATE manual_dispatch SET state='running' WHERE run_id=$1", [
        dispatch.runId,
      ])
      const inspected = await attemptDispatch(fixture, dispatch, writer('writer_identity_changed'))
      assert.strictEqual(inspected.kind, 'decided')
      assert.deepEqual(await dispatchRow(fixture, dispatch.runId), {
        state: 'interrupted',
        safe_code: 'original_run_inspection_required',
      })
      assert.deepEqual(await sentSince(fixture, dispatch), [])
    } finally {
      await fixture.dispose()
    }
  })

  test('a lost database waits; a permanent refusal still fails, whatever the writer check says', async () => {
    const fixture = await manualFixture()
    try {
      const dispatch = await startedDispatch(fixture)
      const unreachable = new URL(fixture.runnerConfig.runnerDatabaseUrl)
      unreachable.port = '1'
      const down = database(unreachable.toString())
      try {
        assert.deepEqual(await attemptDispatch(fixture, dispatch, writer('ok'), down.pool), {
          kind: 'waiting',
          reason: 'database_unavailable',
        })
      } finally {
        await down.close()
      }
      // A check that lost the database before a claim that reaches it: wait, recording nothing.
      const revision = (await readRun(fixture, dispatch.runId)).revision
      const lost = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
      assert.deepEqual(
        await attemptDispatch(fixture, dispatch, async () => {
          throw lost
        }),
        { kind: 'waiting', reason: 'database_unavailable' },
      )
      const shown = await readRun(fixture, dispatch.runId)
      assert.strictEqual(shown.revision, revision)
      assert.strictEqual(shown.dispatch_waiting, undefined)
      await expect(
        attemptDispatch(fixture, dispatch, async () => {
          throw new Error('apply_runner_profile_refused')
        }),
      ).rejects.toThrow('apply_runner_profile_refused')
      // The binding refusal comes before any wait is noted.
      await expect(
        attemptManualDispatch(
          fixture.runner.pool,
          fixture.runnerConfig,
          dispatch.workflowId,
          { changed: true },
          writer('writer_identity_changed'),
        ),
      ).rejects.toThrow('manual_dispatch_binding_mismatch')
      assert.deepEqual(await dispatchRow(fixture, dispatch.runId), {
        state: 'queued',
        safe_code: null,
      })
      assert.deepEqual(await sentSince(fixture, dispatch), [])
    } finally {
      await fixture.dispose()
    }
  })
})
