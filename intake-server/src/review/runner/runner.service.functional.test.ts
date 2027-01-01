import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { check, fc } from '@invimport/test-kit/sequence'
import { manualFixture, type ManualFixture } from '#test/support/manual.ts'
import { until } from '@invimport/test-kit/io'
import type { ManualRunDto } from '@invimport/contracts'
import {
  attemptDispatch,
  chooseLink,
  dispatchRow,
  dispatchRows,
  guardHolder,
  hostClaimed,
  linkDispatch,
  linkEffect,
  readRun,
  recoveryDispatch,
  requestCancel,
  selectedRecoveries,
  selectRecovery,
  sentSince,
  startedDispatch,
  writer,
  type Check,
  type LinkChoice,
  type StartedDispatch,
} from '#test/support/manual-dispatch.ts'
import { database } from '#/db/database.ts'
import { executeManualDispatch, settleRevokedDispatches } from './runner.service.ts'
import { runnerLifecycle, type RunnerLifecycle } from './runner-lifecycle.ts'

useSystemClock()

// The runner's attempts once the writer check passes, which launch apply as a child process.
describe('runner.service', () => {
  test('an unreadable writer, then an unsupported server, waits with nothing sent, and the run starts once both pass', async () => {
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
      const upgraded = await attemptDispatch(
        fixture,
        dispatch,
        writer('server_version_unsupported'),
      )
      assert.deepEqual(upgraded, { kind: 'waiting', reason: 'server_version_unsupported' })
      assert.strictEqual(
        (await readRun(fixture, dispatch.runId)).dispatch_waiting,
        'server_version_unsupported',
      )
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
      // Its stock item is made; the item's barcode link is a recovery of its own.
      assert.strictEqual((await readRun(fixture, revoked.runId)).state, 'settled_incomplete')
      assert.strictEqual((await linkEffect(fixture, revoked.runId)).certainty, 'none')
      assert.strictEqual(await guardHolder(fixture, revoked.runId), 0)
      assert.strictEqual(hostClaimed(fixture), false)
      const sent = await sentSince(fixture, revoked)
      assert.strictEqual(sent.filter((value) => value === 'POST /api/stock/').length, 1)
    } finally {
      await fixture.dispose()
    }
  })

  /** A run whose link reply the fake loses, applied by the runner: its read-back finds no owner. */
  async function lostLink(fixture: ManualFixture) {
    const started = await startedDispatch(fixture)
    await fixture.fake.fault('link_deferred')
    assert.strictEqual((await attemptDispatch(fixture, started, writer('ok'))).kind, 'decided')
    const lost = await readRun(fixture, started.runId)
    assert.strictEqual(lost.state, 'recovery_required')
    assert.strictEqual(await guardHolder(fixture, started.runId), 1)
    return started
  }

  const linkSends = (sent: string[]) => sent.filter((row) => row === 'POST /api/barcode/link/')

  test('a lost barcode link the operator resends is linked once, and its source is free', async () => {
    const fixture = await manualFixture({ media: true, fourth: true })
    try {
      const { runId } = await lostLink(fixture)
      await fixture.fake.fault('')
      const resend = await chooseLink(fixture, runId, 'resend_link')
      assert.strictEqual((await attemptDispatch(fixture, resend, writer('ok'))).kind, 'decided')
      // A repeated delivery only inspects.
      assert.strictEqual((await attemptDispatch(fixture, resend, writer('ok'))).kind, 'decided')
      assert.deepEqual(await dispatchRows(fixture, runId), [
        { state: 'finished', safe_code: null },
        { state: 'finished', safe_code: null },
      ])
      assert.strictEqual(linkSends(await sentSince(fixture, resend)).length, 1)
      assert.strictEqual((await readRun(fixture, runId)).state, 'settled_complete')
      assert.strictEqual((await linkEffect(fixture, runId)).certainty, 'confirmed')
      const items = await fixture.fake.items()
      assert.strictEqual(items.length, 1)
      assert.notStrictEqual(items[0].barcode_hash, '')
      assert.strictEqual(await guardHolder(fixture, runId), 0)
      assert.strictEqual(hostClaimed(fixture), false)
    } finally {
      await fixture.dispose()
    }
  })

  test('a barcode link lost twice settles without it when the operator chooses, and its source is free', async () => {
    const fixture = await manualFixture({ media: true, fourth: true })
    try {
      const { runId } = await lostLink(fixture)
      const resend = await chooseLink(fixture, runId, 'resend_link')
      assert.strictEqual((await attemptDispatch(fixture, resend, writer('ok'))).kind, 'decided')
      assert.strictEqual((await readRun(fixture, runId)).state, 'recovery_required')
      await fixture.fake.fault('')
      const settle = await chooseLink(fixture, runId, 'settle_without_link')
      assert.strictEqual((await attemptDispatch(fixture, settle, writer('ok'))).kind, 'decided')
      assert.deepEqual((await dispatchRows(fixture, runId)).at(-1), {
        state: 'finished',
        safe_code: null,
      })
      // One more scan of the key, and no link.
      assert.deepEqual(await sentSince(fixture, settle), ['POST /api/barcode/'])
      assert.strictEqual((await readRun(fixture, runId)).state, 'settled_incomplete')
      assert.strictEqual((await linkEffect(fixture, runId)).conflict, 'link_not_attributed')
      const items = await fixture.fake.items()
      assert.strictEqual(items.length, 1)
      assert.strictEqual(items[0].barcode_hash, '')
      assert.strictEqual(await guardHolder(fixture, runId), 0)
      assert.strictEqual(hostClaimed(fixture), false)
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
   * Two queued runs, under random orders of writer checks, cancels (before an attempt, during its
   * writer check, or racing it), runner sweeps, stops (before an attempt, during its check, or once
   * it claimed) and restarts. Each is a start or a stock recovery, or on a `/4` target each is a
   * chosen link resend or settle. A stopped runner keeps refusing to claim, so a writer that passes
   * during shutdown is covered. After every step:
   * - a dispatch cancelled before an attempt began is settled as cancelled and never launched;
   * - a stopped runner claims nothing;
   * - each dispatch sends its one write at most once, and a settle sends none;
   * - the source is held exactly while the run's dispatch is queued or its link is unknown;
   * - no host claim is left behind.
   */
  test(
    'seeded sequences of two runs: checks, cancels, sweeps, stops and restarts',
    { timeout: 600000 },
    async () => {
      const stock = await manualFixture()
      const links = await manualFixture({ media: true, fourth: true }).catch(async (error) => {
        await stock.dispose()
        throw error
      })
      const attempt = fc.record({
        kind: fc.constant('attempt' as const),
        run: fc.constantFrom(0, 1),
        check: fc.constantFrom<Check>(
          'ok',
          'server_version_unsupported',
          'server_version_unreadable',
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
      const pairOf = (...kinds: SequenceKind[]) =>
        fc.tuple(fc.constantFrom(...kinds), fc.constantFrom(...kinds))
      const kinds = fc.oneof(
        pairOf('start', 'recovery'),
        pairOf('resend_link', 'settle_without_link'),
      )
      try {
        await check(
          'intake/dispatch-wait',
          'two-runs',
          [kinds, fc.array(event, { minLength: 1, maxLength: 8 })],
          async (runKinds, events) => {
            const fixture = isLinkChoice(runKinds[0]) ? links : stock
            const runs: SequenceRun[] = []
            for (const kind of runKinds) {
              const dispatch = await sequenceDispatch(fixture, kind)
              runs.push({ kind, dispatch, cancelled: false, raced: false, decided: false })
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
                const writes = await writesSent(fixture, run)
                if (run.cancelled) {
                  assert.deepEqual(last, { state: 'finished', safe_code: 'dispatch_cancelled' })
                  assert.strictEqual(writes, 0)
                } else if (!run.raced) {
                  assert.deepEqual(last, { state: 'finished', safe_code: null })
                  assert.strictEqual(writes, writesOf(run.kind))
                  assert.strictEqual(
                    (await readRun(fixture, run.dispatch.runId)).state,
                    // A resumed stock line leaves its link for a recovery of its own.
                    run.kind === 'start' || run.kind === 'resend_link'
                      ? 'settled_complete'
                      : 'settled_incomplete',
                  )
                }
              }
              const path = fixture === links ? '/api/barcode/link/' : '/api/stock/'
              const sent = (await fixture.fake.records()).filter(
                (row) => row.method === 'POST' && row.path === path,
              ).length
              const journalled = await journalledWrites(fixture, fixture === links)
              assert.strictEqual(sent, journalled, 'every write sent was journalled once')
            } finally {
              runner.lifecycle.stop()
              await runner.lifecycle.settled()
              await runner.db.close()
            }
          },
        )
      } finally {
        await links.dispose()
        await stock.dispose()
      }
    },
  )

  test('executeManualDispatch without an injected apply runs the child apply process and settles the dispatch', async () => {
    const fixture = await manualFixture()
    try {
      const dispatch = await startedDispatch(fixture)
      const snapshot = await executeManualDispatch(
        fixture.runner.pool,
        fixture.runnerConfig,
        dispatch.workflowId,
        dispatch.payload,
      )
      assert.strictEqual(snapshot.runId, dispatch.runId)
      assert.strictEqual(snapshot.state, 'settled_complete')
      assert.deepEqual(await dispatchRow(fixture, dispatch.runId), {
        state: 'finished',
        safe_code: null,
      })
      assert.strictEqual(await guardHolder(fixture, dispatch.runId), 0)
      assert.strictEqual((await fixture.fake.stocks()).length, 1)
    } finally {
      await fixture.dispose()
    }
  })
})

type SequenceKind = 'start' | 'recovery' | LinkChoice

function isLinkChoice(kind: SequenceKind): kind is LinkChoice {
  return kind === 'resend_link' || kind === 'settle_without_link'
}

function sequenceDispatch(fixture: ManualFixture, kind: SequenceKind): Promise<StartedDispatch> {
  if (isLinkChoice(kind)) {
    return linkDispatch(fixture, kind)
  }
  return kind === 'start' ? startedDispatch(fixture) : recoveryDispatch(fixture)
}

/** The writes a dispatch of this kind sends once applied: its stock create or its link. */
function writesOf(kind: SequenceKind) {
  return kind === 'settle_without_link' ? 0 : 1
}

interface SequenceRun {
  kind: SequenceKind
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

function sequenceRunner(fixture: ManualFixture): SequenceRunner {
  return { db: database(fixture.runnerConfig.runnerDatabaseUrl), lifecycle: runnerLifecycle() }
}

/** A cancellation as the operator sends it, retried while a runner's publication moves the revision. */
async function sendCancel(fixture: ManualFixture, runId: string) {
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
  fixture: ManualFixture,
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

async function cancelSequenceRun(fixture: ManualFixture, run: SequenceRun) {
  await sendCancel(fixture, run.dispatch.runId)
  if (!run.decided) {
    run.cancelled = true
  }
}

async function sequenceAttempt(
  fixture: ManualFixture,
  runner: SequenceRunner,
  run: SequenceRun,
  step: { check: Check; cancel: string; stop: string },
) {
  const before = await dispatchRows(fixture, run.dispatch.runId)
  const prior = before[before.length - 1]
  const writesBefore = await writesSent(fixture, run)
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
  const writes = await writesSent(fixture, run)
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
    assert.strictEqual(writes, writesBefore)
    return
  }
  if (cancelledAtStart) {
    assert.strictEqual(outcome.kind, 'decided')
    assert.deepEqual(row, { state: 'finished', safe_code: 'dispatch_cancelled' })
    assert.strictEqual(writes, 0, 'a cancelled dispatch never launches')
    return
  }
  if (racing) {
    // The cancel landed before or after the claim; apply sends nothing once it sees it.
    assert.ok(writes <= writesOf(run.kind))
    return
  }
  if (step.check !== 'ok') {
    assert.deepEqual(outcome, { kind: 'waiting', reason: step.check })
    assert.deepEqual(row, { state: 'queued', safe_code: step.check })
    assert.strictEqual(writes, 0)
    return
  }
  if (stoppingAtClaim) {
    assert.deepEqual(outcome, { kind: 'waiting', reason: 'runner_stopping' })
    assert.deepEqual(row, prior, 'a stopped runner claims nothing')
    assert.strictEqual(writes, 0)
    return
  }
  assert.strictEqual(outcome.kind, 'decided')
  assert.deepEqual(row, { state: 'finished', safe_code: null })
  assert.strictEqual(writes, writesOf(run.kind))
}

async function assertSequenceInvariants(fixture: ManualFixture, runs: SequenceRun[]) {
  assert.strictEqual(hostClaimed(fixture), false, 'no host claim is left behind')
  for (const run of runs) {
    const rows = await dispatchRows(fixture, run.dispatch.runId)
    const row = rows[rows.length - 1]
    const writes = await writesSent(fixture, run)
    assert.ok(writes <= writesOf(run.kind), 'each dispatch sends its write at most once')
    if (row.safe_code === 'dispatch_cancelled') {
      assert.strictEqual(writes, 0, 'a cancelled dispatch never launches')
    }
    assert.notStrictEqual(row.state, 'running', 'no claim outlives its attempt')
    const linkUnknown =
      isLinkChoice(run.kind) &&
      (await linkEffect(fixture, run.dispatch.runId)).certainty === 'unknown'
    assert.strictEqual(
      await guardHolder(fixture, run.dispatch.runId),
      row.state === 'queued' || linkUnknown ? 1 : 0,
      'the source is held exactly while the dispatch is queued or its link is unknown',
    )
  }
}

/** The writes the dispatch's journal authorised: each is sent once it is recorded. */
async function writesSent(fixture: ManualFixture, run: SequenceRun) {
  const rows = isLinkChoice(run.kind)
    ? await fixture.db.pool.query(
        `SELECT count(*)::int AS n FROM executor_supported_intent
          WHERE run_id=$1 AND kind='create' AND recovery_id=ANY($2::uuid[])`,
        [run.dispatch.runId, selectedRecoveries(run.dispatch)],
      )
    : await fixture.db.pool.query(
        `SELECT count(*)::int AS n FROM executor_supported_intent
          WHERE run_id=$1 AND kind='create'
            AND convert_from(request_bytes,'UTF8')::jsonb->>'kind'='create_stock'`,
        [run.dispatch.runId],
      )
  return rows.rows[0].n as number
}

/** Every link, or every stock create, that any run of the fixture journalled. */
async function journalledWrites(fixture: ManualFixture, links: boolean) {
  const rows = await fixture.db.pool.query(
    `SELECT count(*)::int AS n FROM executor_supported_intent
      WHERE kind='create' AND convert_from(request_bytes,'UTF8')::jsonb->>'kind'=$1`,
    [links ? 'link_stock_barcode' : 'create_stock'],
  )
  return rows.rows[0].n as number
}
