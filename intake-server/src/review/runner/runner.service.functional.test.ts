import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { check, fc } from '@invimport/test-kit/sequence'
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
  type Check,
} from '#test/support/manual-dispatch.ts'
import { database } from '#/db/database.ts'

useSystemClock()

// The runner's attempts once the writer check passes, which launch apply as a child process.
describe('runner.service', () => {
  test('an unreadable writer waits with nothing sent, then the run starts once it reads', async () => {
    const fixture = await manualFixture()
    try {
      const dispatch = await startedDispatch(fixture)
      const waiting = await attemptDispatch(fixture, dispatch, writer('writer_identity_unreadable'))
      assert.deepEqual(waiting, { kind: 'waiting', reason: 'writer_identity_unreadable' })
      assert.deepEqual(await dispatchRow(fixture, dispatch.runId), {
        state: 'queued',
        safe_code: 'writer_identity_unreadable',
      })
      const shown = await readRun(fixture, dispatch.runId)
      assert.strictEqual(shown.state, 'queued')
      assert.strictEqual(shown.dispatch_state, 'queued')
      assert.strictEqual(shown.dispatch_waiting, 'writer_identity_unreadable')
      assert.deepEqual(await sentSince(fixture, dispatch), [])

      const decided = await attemptDispatch(fixture, dispatch, writer('ok'))
      assert.strictEqual(decided.kind, 'decided')
      assert.deepEqual(await dispatchRow(fixture, dispatch.runId), {
        state: 'finished',
        safe_code: null,
      })
      const settled = await readRun(fixture, dispatch.runId)
      assert.strictEqual(settled.state, 'settled_complete')
      assert.strictEqual(settled.dispatch_waiting, undefined)
      const sent = await sentSince(fixture, dispatch)
      assert.strictEqual(sent.filter((value) => value === 'POST /api/stock/').length, 1)
    } finally {
      await fixture.dispose()
    }
  })

  test('a changed writer waits across a runner restart and starts once, when the writer is restored', async () => {
    const fixture = await manualFixture()
    try {
      const dispatch = await startedDispatch(fixture)
      assert.deepEqual(
        await attemptDispatch(fixture, dispatch, writer('writer_identity_changed')),
        {
          kind: 'waiting',
          reason: 'writer_identity_changed',
        },
      )
      const revision = (await readRun(fixture, dispatch.runId)).revision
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
        // The same reason again is not news: the run's revision stays put.
        assert.strictEqual((await readRun(fixture, dispatch.runId)).revision, revision)
        assert.deepEqual(await sentSince(fixture, dispatch), [])
        const decided = await attemptDispatch(fixture, dispatch, writer('ok'), restarted.pool)
        assert.strictEqual(decided.kind, 'decided')
        // A repeated delivery after the run finished only inspects, whatever the writer check says.
        for (const outcome of ['ok', 'writer_identity_changed'] as const) {
          const again = await attemptDispatch(fixture, dispatch, writer(outcome), restarted.pool)
          assert.strictEqual(again.kind, 'decided')
        }
      } finally {
        await restarted.close()
      }
      assert.strictEqual((await readRun(fixture, dispatch.runId)).state, 'settled_complete')
      const sent = await sentSince(fixture, dispatch)
      assert.strictEqual(sent.filter((value) => value === 'POST /api/stock/').length, 1)
      assert.strictEqual(
        (await fixture.fake.stocks()).length,
        1,
        'exactly one stock item at the end',
      )
    } finally {
      await fixture.dispose()
    }
  })

  test('control: a run cancelled before a passing check is settled by apply, which sends nothing', async () => {
    const fixture = await manualFixture()
    try {
      const dispatch = await startedDispatch(fixture)
      await requestCancel(fixture, dispatch.runId)
      assert.strictEqual((await attemptDispatch(fixture, dispatch, writer('ok'))).kind, 'decided')
      assert.deepEqual(await dispatchRow(fixture, dispatch.runId), {
        state: 'finished',
        safe_code: null,
      })
      assert.strictEqual((await readRun(fixture, dispatch.runId)).state, 'settled_incomplete')
      assert.strictEqual(await guardHolder(fixture, dispatch.runId), 0)
      assert.deepEqual(await sentSince(fixture, dispatch), [])
    } finally {
      await fixture.dispose()
    }
  })

  /**
   * Random orders of writer checks, cancels and runner restarts. A cancel can land between the
   * writer check and the claim, as well as between attempts. After every attempt: nothing is sent
   * before a passing check, at most one stock create is ever sent, and a cancel that precedes the
   * first passing check leaves the run settled with its source released and nothing sent.
   */
  test('seeded sequences of writer checks, cancels and restarts', { timeout: 300000 }, async () => {
    const fixture = await manualFixture()
    const step = fc.record({
      check: fc.constantFrom<Check>('ok', 'writer_identity_changed', 'writer_identity_unreadable'),
      cancel: fc.constantFrom('none', 'before', 'during_check'),
      restart: fc.boolean(),
    })
    try {
      await check(
        'intake/dispatch-wait',
        'attempts',
        [fc.array(step, { minLength: 1, maxLength: 6 })],
        async (steps) => {
          const dispatch = await startedDispatch(fixture)
          let pool = database(fixture.runnerConfig.runnerDatabaseUrl)
          let cancelled = false
          let passed = false
          let decided = false
          try {
            for (const next of [
              ...steps,
              { check: 'ok' as const, cancel: 'none', restart: false },
            ]) {
              if (decided) {
                break
              }
              if (next.restart) {
                await pool.close()
                pool = database(fixture.runnerConfig.runnerDatabaseUrl)
              }
              const cancelNow = async () => {
                if (!cancelled) {
                  await requestCancel(fixture, dispatch.runId)
                  cancelled = true
                }
              }
              if (next.cancel === 'before') {
                await cancelNow()
              }
              const outcome = await attemptDispatch(
                fixture,
                dispatch,
                writer(next.check, next.cancel === 'during_check' ? cancelNow : undefined),
                pool.pool,
              )
              passed ||= next.check === 'ok'
              decided = outcome.kind === 'decided'
              const sent = await sentSince(fixture, dispatch)
              const row = await dispatchRow(fixture, dispatch.runId)
              const creates = sent.filter((value) => value === 'POST /api/stock/').length
              if (!passed) {
                assert.deepEqual(sent, [], 'nothing is sent before a passing check')
              }
              assert.ok(creates <= 1, 'at most one stock create')
              if (outcome.kind === 'waiting') {
                assert.strictEqual(row.state, 'queued')
                assert.strictEqual(row.safe_code, outcome.reason)
                assert.ok(!passed, 'a passing check never waits')
              } else {
                assert.strictEqual(row.state, 'finished')
                assert.strictEqual(row.safe_code, null)
              }
            }
            assert.ok(decided, 'a passing check decides the dispatch')
            const shown = await readRun(fixture, dispatch.runId)
            const sent = await sentSince(fixture, dispatch)
            const creates = sent.filter((value) => value === 'POST /api/stock/').length
            if (cancelled) {
              assert.strictEqual(shown.state, 'settled_incomplete')
              assert.strictEqual(creates, 0)
              assert.strictEqual(await guardHolder(fixture, dispatch.runId), 0)
            } else {
              assert.strictEqual(shown.state, 'settled_complete')
              assert.strictEqual(creates, 1)
            }
          } finally {
            await pool.close()
          }
        },
      )
    } finally {
      await fixture.dispose()
    }
  })
})
