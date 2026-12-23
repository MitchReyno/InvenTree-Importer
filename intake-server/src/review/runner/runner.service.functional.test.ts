import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { check, fc } from '@invimport/test-kit/sequence'
import { manualFixture } from '#test/support/manual.ts'
import { until } from '@invimport/test-kit/io'
import type { ManualRunDto } from '@invimport/contracts'
import {
  attemptDispatch,
  dispatchRow,
  dispatchRows,
  guardHolder,
  hostClaimed,
  readRun,
  recoveryDispatch,
  requestCancel,
  selectRecovery,
  sentSince,
  startedDispatch,
  writer,
  type Check,
  type Fixture,
  type StartedDispatch,
} from '#test/support/manual-dispatch.ts'
import { database } from '#/db/database.ts'
import { settleRevokedDispatches } from './runner.service.ts'
import { runnerLifecycle, type RunnerLifecycle } from './runner-lifecycle.ts'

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

  test('a fresh recovery selected after a cancellation revoked the waiting one applies once', async () => {
    const fixture = await manualFixture()
    try {
      const revoked = await recoveryDispatch(fixture)
      assert.strictEqual(
        (await attemptDispatch(fixture, revoked, writer('writer_identity_changed'))).kind,
        'waiting',
      )
      await requestCancel(fixture, revoked.runId)
      assert.strictEqual(
        await settleRevokedDispatches(fixture.runner.pool, fixture.runnerConfig),
        1,
      )
      assert.strictEqual(await guardHolder(fixture, revoked.runId), 0)
      const fresh = await selectRecovery(fixture, revoked.runId, revoked.lotId)
      assert.strictEqual(await guardHolder(fixture, revoked.runId), 1)
      // Control: a recovery selected after the cancellation is queued, not stopping.
      assert.strictEqual((await readRun(fixture, revoked.runId)).state, 'queued')
      assert.strictEqual((await attemptDispatch(fixture, fresh, writer('ok'))).kind, 'decided')
      assert.deepEqual(await dispatchRows(fixture, revoked.runId), [
        { state: 'finished', safe_code: 'dispatch_cancelled' },
        { state: 'finished', safe_code: null },
      ])
      assert.strictEqual((await readRun(fixture, revoked.runId)).state, 'settled_complete')
      assert.strictEqual(await guardHolder(fixture, revoked.runId), 0)
      assert.strictEqual(hostClaimed(fixture), false)
      const sent = await sentSince(fixture, revoked)
      assert.strictEqual(sent.filter((value) => value === 'POST /api/stock/').length, 1)
    } finally {
      await fixture.dispose()
    }
  })

  test(
    'a statement timeout before the claim waits, and the run applies once the lock is free',
    { timeout: 60000 },
    async () => {
      const fixture = await manualFixture()
      try {
        const dispatch = await startedDispatch(fixture)
        // Another transaction holds the dispatch row past the runner's `statement_timeout`.
        const holder = await fixture.db.pool.connect()
        try {
          await holder.query('BEGIN')
          await holder.query('SELECT 1 FROM manual_dispatch WHERE run_id=$1 FOR UPDATE', [
            dispatch.runId,
          ])
          assert.deepEqual(await attemptDispatch(fixture, dispatch, writer('ok')), {
            kind: 'waiting',
            reason: 'database_unavailable',
          })
          await holder.query('COMMIT')
        } finally {
          holder.release()
        }
        assert.deepEqual(await dispatchRow(fixture, dispatch.runId), {
          state: 'queued',
          safe_code: null,
        })
        assert.deepEqual(await sentSince(fixture, dispatch), [])
        assert.strictEqual((await attemptDispatch(fixture, dispatch, writer('ok'))).kind, 'decided')
        assert.strictEqual((await readRun(fixture, dispatch.runId)).state, 'settled_complete')
        const sent = await sentSince(fixture, dispatch)
        assert.strictEqual(sent.filter((value) => value === 'POST /api/stock/').length, 1)
      } finally {
        await fixture.dispose()
      }
    },
  )

  test('a runner stopped while its apply runs waits for the child, which is reaped and its host claim released', async () => {
    const fixture = await manualFixture()
    try {
      const dispatch = await startedDispatch(fixture)
      const lifecycle = runnerLifecycle()
      const attempt = lifecycle.track(() =>
        attemptDispatch(fixture, dispatch, writer('ok'), fixture.runner.pool, lifecycle.stopping),
      )
      await until(
        'the dispatch is claimed',
        async () => (await dispatchRow(fixture, dispatch.runId)).state,
        (state) => state !== 'queued',
      )
      lifecycle.stop()
      await lifecycle.settled()
      // Checked before the attempt is awaited: `settled` alone must cover the child.
      assert.strictEqual(hostClaimed(fixture), false)
      assert.deepEqual(await dispatchRow(fixture, dispatch.runId), {
        state: 'finished',
        safe_code: null,
      })
      assert.strictEqual((await attempt).kind, 'decided')
      const sent = await sentSince(fixture, dispatch)
      assert.strictEqual(sent.filter((value) => value === 'POST /api/stock/').length, 1)
    } finally {
      await fixture.dispose()
    }
  })

  /**
   * Two queued runs, each a start or a recovery, under random orders of writer checks, cancels
   * (before an attempt, during its writer check, or racing it), runner sweeps, stops (before an
   * attempt, during its check, or once it claimed) and restarts. A stopped runner keeps refusing to
   * claim, so a writer that passes during shutdown is covered. After every step:
   * - a dispatch cancelled before an attempt began is settled as cancelled and never launched;
   * - a stopped runner claims nothing;
   * - at most one stock create per run;
   * - the source is held exactly while the run's dispatch is queued (nothing here is unknown, so a
   *   settled journal is always safe);
   * - no host claim is left behind.
   */
  test(
    'seeded sequences of two runs: checks, cancels, sweeps, stops and restarts',
    { timeout: 600000 },
    async () => {
      const fixture = await manualFixture()
      const attempt = fc.record({
        kind: fc.constant('attempt' as const),
        run: fc.constantFrom(0, 1),
        check: fc.constantFrom<Check>(
          'ok',
          'writer_identity_changed',
          'writer_identity_unreadable',
        ),
        cancel: fc.constantFrom('none', 'during_check', 'racing'),
        stop: fc.constantFrom('none', 'during_check', 'claimed'),
      })
      const event = fc.oneof(
        attempt,
        fc.record({ kind: fc.constant('cancel' as const), run: fc.constantFrom(0, 1) }),
        // A sweep, alone or with a cancel of one run sent while it settles.
        fc.record({
          kind: fc.constant('sweep' as const),
          racing: fc.constantFrom<number | null>(null, 0, 1),
        }),
        fc.record({ kind: fc.constant('stop' as const) }),
        fc.record({ kind: fc.constant('restart' as const) }),
      )
      const kinds = fc.tuple(
        fc.constantFrom('start', 'recovery'),
        fc.constantFrom('start', 'recovery'),
      )
      try {
        await check(
          'intake/dispatch-wait',
          'two-runs',
          [kinds, fc.array(event, { minLength: 1, maxLength: 8 })],
          async (runKinds, events) => {
            const runs: SequenceRun[] = []
            for (const kind of runKinds) {
              const dispatch =
                kind === 'start' ? await startedDispatch(fixture) : await recoveryDispatch(fixture)
              runs.push({ dispatch, cancelled: false, raced: false, decided: false })
            }
            let runner = sequenceRunner(fixture)
            try {
              for (const next of events) {
                if (next.kind === 'cancel') {
                  await cancelSequenceRun(fixture, runs[next.run])
                } else if (next.kind === 'sweep') {
                  await sequenceSweep(fixture, runner, runs, next.racing)
                } else if (next.kind === 'stop') {
                  runner.lifecycle.stop()
                  await runner.lifecycle.settled()
                } else if (next.kind === 'restart') {
                  await runner.db.close()
                  runner = sequenceRunner(fixture)
                } else {
                  await sequenceAttempt(fixture, runner, runs[next.run], next)
                }
                await assertSequenceInvariants(fixture, runs)
              }
              // A fresh runner finishes what is left.
              await runner.db.close()
              runner = sequenceRunner(fixture)
              for (const run of runs) {
                for (let tries = 0; tries < 2 && !run.decided; tries += 1) {
                  await sequenceAttempt(fixture, runner, run, {
                    check: 'ok',
                    cancel: 'none',
                    stop: 'none',
                  })
                }
                assert.ok(run.decided, 'a passing check decides the dispatch')
              }
              await assertSequenceInvariants(fixture, runs)
              for (const run of runs) {
                const rows = await dispatchRows(fixture, run.dispatch.runId)
                const last = rows[rows.length - 1]
                const creates = await createsSent(fixture, run.dispatch.runId)
                if (run.cancelled) {
                  assert.deepEqual(last, { state: 'finished', safe_code: 'dispatch_cancelled' })
                  assert.strictEqual(creates, 0)
                } else if (!run.raced) {
                  assert.deepEqual(last, { state: 'finished', safe_code: null })
                  assert.strictEqual(creates, 1)
                  assert.strictEqual(
                    (await readRun(fixture, run.dispatch.runId)).state,
                    'settled_complete',
                  )
                }
              }
              const stocks = (await fixture.fake.records()).filter(
                (row) => row.method === 'POST' && row.path === '/api/stock/',
              ).length
              let journalled = 0
              for (const run of await allRunIds(fixture)) {
                journalled += await createsSent(fixture, run)
              }
              assert.strictEqual(stocks, journalled, 'every stock create sent was journalled once')
            } finally {
              runner.lifecycle.stop()
              await runner.lifecycle.settled()
              await runner.db.close()
            }
          },
        )
      } finally {
        await fixture.dispose()
      }
    },
  )
})

interface SequenceRun {
  dispatch: StartedDispatch
  /** A cancellation committed before an attempt decided the dispatch, so none may launch it. */
  cancelled: boolean
  /** A cancellation raced an attempt that decided the dispatch: before or after its claim. */
  raced: boolean
  decided: boolean
}

interface SequenceRunner {
  db: ReturnType<typeof database>
  lifecycle: RunnerLifecycle
}

function sequenceRunner(fixture: Fixture): SequenceRunner {
  return { db: database(fixture.runnerConfig.runnerDatabaseUrl), lifecycle: runnerLifecycle() }
}

/** A cancellation as the operator sends it, retried while a runner's publication moves the revision. */
async function sendCancel(fixture: Fixture, runId: string) {
  for (let tries = 0; ; tries += 1) {
    const current = (await fixture.http(`/runs/${runId}`)).value as ManualRunDto
    const sent = await fixture.http(`/runs/${runId}/cancel`, {
      expected_run_revision: current.revision,
    })
    if (sent.status === 200) {
      return
    }
    assert.ok(sent.status === 412 && tries < 10, JSON.stringify(sent.value))
  }
}

/**
 * A sweep settles every run cancelled before it. A cancel sent while it runs lands before or after
 * the sweep reads that run; its dispatch says which.
 */
async function sequenceSweep(
  fixture: Fixture,
  runner: SequenceRunner,
  runs: SequenceRun[],
  racingIndex: number | null,
) {
  const racing = racingIndex === null ? null : runs[racingIndex]
  const newlyCancelled = racing !== null && !racing.decided && !racing.cancelled
  await Promise.all([
    settleRevokedDispatches(runner.db.pool, fixture.runnerConfig),
    racing && sendCancel(fixture, racing.dispatch.runId),
  ])
  for (const run of runs) {
    if (run === racing && newlyCancelled) {
      run.cancelled = true
      run.decided = (await dispatchRows(fixture, run.dispatch.runId)).at(-1)!.state !== 'queued'
    } else {
      run.decided ||= run.cancelled
    }
  }
}

async function cancelSequenceRun(fixture: Fixture, run: SequenceRun) {
  await sendCancel(fixture, run.dispatch.runId)
  if (!run.decided) {
    run.cancelled = true
  }
}

async function sequenceAttempt(
  fixture: Fixture,
  runner: SequenceRunner,
  run: SequenceRun,
  step: { check: Check; cancel: string; stop: string },
) {
  const before = await dispatchRows(fixture, run.dispatch.runId)
  const prior = before[before.length - 1]
  const createsBefore = await createsSent(fixture, run.dispatch.runId)
  const during = async () => {
    if (step.cancel === 'during_check') {
      await cancelSequenceRun(fixture, run)
    }
    if (step.stop === 'during_check') {
      runner.lifecycle.stop()
    }
  }
  const cancelledAtStart = run.cancelled || step.cancel === 'during_check'
  const stoppedBefore = runner.lifecycle.stopping()
  let ended = false
  const attempted = runner.lifecycle
    .track(() =>
      attemptDispatch(
        fixture,
        run.dispatch,
        writer(step.check, during),
        runner.db.pool,
        runner.lifecycle.stopping,
      ),
    )
    .finally(() => {
      ended = true
    })
  const racing = step.cancel === 'racing' ? sendCancel(fixture, run.dispatch.runId) : null
  if (step.stop === 'claimed') {
    await until(
      'the attempt claimed or ended',
      async () => ended || (await dispatchRows(fixture, run.dispatch.runId)).at(-1)!.state,
      (value) => value === true || value === 'running',
    )
    runner.lifecycle.stop()
    await runner.lifecycle.settled()
  }
  const outcome = await attempted
  await racing
  // A stop once the attempt claimed comes too late to hold it back.
  const stoppingAtClaim = stoppedBefore || step.stop === 'during_check'
  const rows = await dispatchRows(fixture, run.dispatch.runId)
  const row = rows[rows.length - 1]
  const creates = await createsSent(fixture, run.dispatch.runId)
  const wasDecided = run.decided
  if (racing && !run.decided) {
    // A dispatch still queued after the race was not claimed, so the cancel revoked it; a decided
    // one may have been claimed before the cancel or settled after it.
    if (row.state === 'queued') {
      run.cancelled = true
    } else {
      run.raced = true
    }
  }
  run.decided ||= outcome.kind === 'decided'
  if (wasDecided || prior.state !== 'queued') {
    assert.strictEqual(outcome.kind, 'decided', 'a decided dispatch only inspects')
    assert.strictEqual(creates, createsBefore)
    return
  }
  if (cancelledAtStart) {
    assert.strictEqual(outcome.kind, 'decided')
    assert.deepEqual(row, { state: 'finished', safe_code: 'dispatch_cancelled' })
    assert.strictEqual(creates, 0, 'a cancelled dispatch never launches')
    return
  }
  if (racing) {
    // The cancel landed before or after the claim; apply sends nothing once it sees it.
    assert.ok(creates <= 1)
    return
  }
  if (step.check !== 'ok') {
    assert.deepEqual(outcome, { kind: 'waiting', reason: step.check })
    assert.deepEqual(row, { state: 'queued', safe_code: step.check })
    assert.strictEqual(creates, 0)
    return
  }
  if (stoppingAtClaim) {
    assert.deepEqual(outcome, { kind: 'waiting', reason: 'runner_stopping' })
    assert.deepEqual(row, prior, 'a stopped runner claims nothing')
    assert.strictEqual(creates, 0)
    return
  }
  assert.strictEqual(outcome.kind, 'decided')
  assert.deepEqual(row, { state: 'finished', safe_code: null })
  assert.strictEqual(creates, 1)
}

async function assertSequenceInvariants(fixture: Fixture, runs: SequenceRun[]) {
  assert.strictEqual(hostClaimed(fixture), false, 'no host claim is left behind')
  for (const run of runs) {
    const rows = await dispatchRows(fixture, run.dispatch.runId)
    const row = rows[rows.length - 1]
    const creates = await createsSent(fixture, run.dispatch.runId)
    assert.ok(creates <= 1, 'at most one stock create per run')
    if (row.safe_code === 'dispatch_cancelled') {
      assert.strictEqual(creates, 0, 'a cancelled dispatch never launches')
    }
    assert.notStrictEqual(row.state, 'running', 'no claim outlives its attempt')
    assert.strictEqual(
      await guardHolder(fixture, run.dispatch.runId),
      row.state === 'queued' ? 1 : 0,
      'the source is held exactly while the dispatch is queued',
    )
  }
}

/** Stock creates the run's journal authorised: each is sent once it is recorded. */
async function createsSent(fixture: Fixture, runId: string) {
  const rows = await fixture.db.pool.query(
    "SELECT count(*)::int AS n FROM executor_intent WHERE run_id=$1 AND kind='create_stock'",
    [runId],
  )
  return rows.rows[0].n as number
}

async function allRunIds(fixture: Fixture) {
  const rows = await fixture.db.pool.query('SELECT id FROM executor_run')
  return rows.rows.map((row: { id: string }) => row.id)
}
