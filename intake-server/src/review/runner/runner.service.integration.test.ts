import type { Pool } from 'pg'
import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { manualFixture } from '#test/support/manual.ts'
import { applyInProcess } from '#test/support/in-process-apply.ts'
import {
  attemptDispatch,
  chooseLink,
  dispatchRow,
  dispatchRows,
  guardHolder,
  hostClaimed,
  linkDispatch,
  linkEffect,
  listedPass,
  readRun,
  recoveryDispatch,
  requestCancel,
  selectedRecoveries,
  sentSince,
  startedDispatch,
  writer,
  type Fixture,
  type StartedDispatch,
} from '#test/support/manual-dispatch.ts'
import { database } from '#/db/database.ts'
import {
  attemptManualDispatch,
  executeManualDispatch,
  settleRevokedDispatches,
} from './runner.service.ts'
import { inProcessDispatchApply } from '#test/support/in-process-apply.ts'
import { lockRunDispatchDecision, shareTargetDispatches } from '#/review/dispatches.repository.ts'
import { lockTarget } from '#/execution/cutover-policy.service.ts'
import { ExternalGate } from '#/execution/ownership.service.ts'
import { settlesWithin } from '@invimport/test-kit/owned'

useSystemClock()

/** Waits until `count` backends wait on a lock, so the order they queue in is known. */
async function untilLockWaits(fixture: { db: { pool: Pool } }, count: number) {
  for (let tries = 0; tries < 200; tries++) {
    const waiting = await fixture.db.pool.query(
      `SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'`,
    )
    if ((waiting.rowCount ?? 0) >= count) {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error(`fewer than ${count} lock waits`)
}

/** The runner's pool, refusing every connection once a dispatch has been claimed. */
function losingAfterClaim(fixture: Fixture) {
  const { pool } = fixture.runner
  const connect = async () => {
    const claimed = await fixture.db.pool.query(
      "SELECT 1 FROM manual_dispatch WHERE state='running'",
    )
    if (claimed.rowCount) {
      throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
    }
    return pool.connect()
  }
  return {
    pool: new Proxy(pool, {
      get: (target, name) => (name === 'connect' ? connect : Reflect.get(target, name, target)),
    }),
  }
}

const LINK_CHOICES = ['resend_link', 'settle_without_link'] as const

/** The run's newest dispatch as stored. */
async function newestRow(fixture: Fixture, runId: string) {
  return (await dispatchRows(fixture, runId)).at(-1)
}

/** The dispatch, counting only what the fake serves from now on. */
async function servedFromNow(fixture: Fixture, dispatch: StartedDispatch) {
  return { ...dispatch, served: (await fixture.fake.records()).length }
}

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
        // The server was upgraded since: the new reason is stored and shown too.
        for (const reason of ['server_version_unsupported', 'server_version_unreadable'] as const) {
          await attemptDispatch(fixture, dispatch, writer(reason), restarted.pool)
          assert.strictEqual((await readRun(fixture, dispatch.runId)).dispatch_waiting, reason)
        }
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
      // Until the runner settles it, the round is stopping, no longer waiting for the writer.
      const stopping = await readRun(fixture, dispatch.runId)
      assert.strictEqual(stopping.state, 'stopping')
      assert.strictEqual(stopping.dispatch_state, 'queued')
      assert.strictEqual(stopping.dispatch_waiting, undefined)
      const settled = await attemptDispatch(fixture, dispatch, writer('writer_identity_changed'))
      assert.strictEqual(settled.kind, 'decided')
      assert.deepEqual(await dispatchRow(fixture, dispatch.runId), {
        state: 'finished',
        safe_code: 'dispatch_cancelled',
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

  test('a cancelled start is never claimed, even when the writer check passes', async () => {
    const fixture = await manualFixture()
    try {
      const dispatch = await startedDispatch(fixture)
      await requestCancel(fixture, dispatch.runId)
      assert.strictEqual((await attemptDispatch(fixture, dispatch, writer('ok'))).kind, 'decided')
      // Settled as revoked, never claimed: apply was not launched for it.
      assert.deepEqual(await dispatchRow(fixture, dispatch.runId), {
        state: 'finished',
        safe_code: 'dispatch_cancelled',
      })
      assert.strictEqual(await guardHolder(fixture, dispatch.runId), 0)
      assert.strictEqual(hostClaimed(fixture), false)
      assert.deepEqual(await sentSince(fixture, dispatch), [])
    } finally {
      await fixture.dispose()
    }
  })

  test('the runner settles a cancelled run while another dispatch waits for the writer', async () => {
    const fixture = await manualFixture()
    try {
      const waiting = await startedDispatch(fixture)
      const cancelled = await startedDispatch(fixture)
      assert.strictEqual(
        (await attemptDispatch(fixture, waiting, writer('writer_identity_changed'))).kind,
        'waiting',
      )
      await requestCancel(fixture, cancelled.runId)
      // No attempt reaches the cancelled dispatch: the waiting one holds the queue's only worker.
      assert.strictEqual(
        await settleRevokedDispatches(fixture.runner.pool, fixture.runnerConfig),
        1,
      )
      assert.deepEqual(await dispatchRow(fixture, cancelled.runId), {
        state: 'finished',
        safe_code: 'dispatch_cancelled',
      })
      assert.strictEqual(await guardHolder(fixture, cancelled.runId), 0)
      // Control: the waiting dispatch is left as it is.
      assert.deepEqual(await dispatchRow(fixture, waiting.runId), {
        state: 'queued',
        safe_code: 'writer_identity_changed',
      })
      assert.strictEqual(await guardHolder(fixture, waiting.runId), 1)
      assert.strictEqual(
        await settleRevokedDispatches(fixture.runner.pool, fixture.runnerConfig),
        0,
      )
      // The second run's capture reads InvenTree; neither run writes.
      const sent = await sentSince(fixture, waiting)
      assert.deepEqual(
        sent.filter((value) => !value.startsWith('GET ')),
        [],
      )
    } finally {
      await fixture.dispose()
    }
  })

  test('a cancellation newer than a waiting recovery revokes it, and its settled source is released', async () => {
    const fixture = await manualFixture()
    try {
      const dispatch = await recoveryDispatch(fixture)
      assert.strictEqual(
        (await attemptDispatch(fixture, dispatch, writer('writer_identity_unreadable'))).kind,
        'waiting',
      )
      assert.strictEqual(await guardHolder(fixture, dispatch.runId), 1)
      await requestCancel(fixture, dispatch.runId)
      assert.strictEqual((await attemptDispatch(fixture, dispatch, writer('ok'))).kind, 'decided')
      assert.deepEqual(await dispatchRow(fixture, dispatch.runId), {
        state: 'finished',
        safe_code: 'dispatch_cancelled',
      })
      assert.strictEqual((await readRun(fixture, dispatch.runId)).state, 'settled_incomplete')
      assert.strictEqual(await guardHolder(fixture, dispatch.runId), 0)
      assert.strictEqual(hostClaimed(fixture), false)
      assert.deepEqual(await sentSince(fixture, dispatch), [])
    } finally {
      await fixture.dispose()
    }
  })

  test(
    'a cancellation is settled however many dispatches are queued before it',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture()
      try {
        // More than one pass's worth, none cancelled, ahead of the one that is.
        for (let i = 0; i < 11; i += 1) {
          await startedDispatch(fixture)
        }
        const cancelled = await startedDispatch(fixture)
        await requestCancel(fixture, cancelled.runId)
        assert.strictEqual(
          await settleRevokedDispatches(fixture.runner.pool, fixture.runnerConfig),
          1,
        )
        assert.deepEqual(await dispatchRow(fixture, cancelled.runId), {
          state: 'finished',
          safe_code: 'dispatch_cancelled',
        })
        assert.strictEqual(await guardHolder(fixture, cancelled.runId), 0)
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'a page of recoveries chosen after their cancellation does not hide a revoked dispatch',
    { timeout: 120000 },
    async () => {
      const fixture = await manualFixture()
      try {
        // Queued, in cancelled runs, and not revoked: a full page of candidates that stay queued.
        const fresh = []
        for (let i = 0; i < 10; i += 1) {
          fresh.push(await recoveryDispatch(fixture))
        }
        const cancelled = await startedDispatch(fixture)
        await requestCancel(fixture, cancelled.runId)
        assert.strictEqual(
          await settleRevokedDispatches(fixture.runner.pool, fixture.runnerConfig),
          1,
        )
        assert.deepEqual(await dispatchRow(fixture, cancelled.runId), {
          state: 'finished',
          safe_code: 'dispatch_cancelled',
        })
        for (const dispatch of fresh) {
          assert.strictEqual((await dispatchRow(fixture, dispatch.runId)).state, 'queued')
        }
      } finally {
        await fixture.dispose()
      }
    },
  )

  test('one dispatch that cannot be read does not hold back settling the others', async () => {
    const fixture = await manualFixture()
    try {
      const broken = await startedDispatch(fixture)
      const cancelled = await startedDispatch(fixture)
      await requestCancel(fixture, broken.runId)
      await requestCancel(fixture, cancelled.runId)
      // Storage damage the immutability trigger would refuse, so the trigger is set aside for it.
      await fixture.db.pool.query('ALTER TABLE manual_dispatch DISABLE TRIGGER USER')
      await fixture.db.pool.query(
        "UPDATE manual_dispatch SET recovery_digest=decode(repeat('00', 32), 'hex') WHERE run_id=$1",
        [broken.runId],
      )
      await fixture.db.pool.query('ALTER TABLE manual_dispatch ENABLE TRIGGER USER')
      const failed: string[] = []
      const failures = {
        failed: (key: string) => failed.push(key),
        succeeded: () => {},
        gone: () => {},
      }
      assert.strictEqual(
        await settleRevokedDispatches(fixture.runner.pool, fixture.runnerConfig, failures),
        1,
      )
      assert.strictEqual(failed.length, 1)
      assert.strictEqual((await dispatchRow(fixture, broken.runId)).state, 'queued')
      assert.deepEqual(await dispatchRow(fixture, cancelled.runId), {
        state: 'finished',
        safe_code: 'dispatch_cancelled',
      })
      // Control: without a failure run the fault is thrown.
      await expect(
        settleRevokedDispatches(fixture.runner.pool, fixture.runnerConfig),
      ).rejects.toThrow()
    } finally {
      await fixture.dispose()
    }
  })

  test('a cancellation waits while the runner decides a dispatch of its run', async () => {
    const fixture = await manualFixture()
    try {
      const dispatch = await startedDispatch(fixture)
      const decider = await fixture.runner.pool.connect()
      let cancelling: Promise<void> | undefined
      try {
        await decider.query('BEGIN')
        await lockRunDispatchDecision(decider, dispatch.runId)
        cancelling = requestCancel(fixture, dispatch.runId)
        assert.strictEqual(await settlesWithin(cancelling, 500), false)
        await decider.query('COMMIT')
      } finally {
        decider.release()
      }
      // Control: once the decision commits, the cancellation lands.
      await cancelling
      assert.strictEqual(
        await settleRevokedDispatches(fixture.runner.pool, fixture.runnerConfig),
        1,
      )
    } finally {
      await fixture.dispose()
    }
  })

  test('a repeated cancel and the runner settling its revoked dispatch both finish, whichever reaches the target first', async () => {
    for (const first of ['cancel', 'settle'] as const) {
      const fixture = await manualFixture()
      try {
        const dispatch = await startedDispatch(fixture)
        await requestCancel(fixture, dispatch.runId)
        const revision = (await readRun(fixture, dispatch.runId)).revision
        const cancel = () =>
          fixture.http(`/runs/${dispatch.runId}/cancel`, { expected_run_revision: revision })
        const settle = () => settleRevokedDispatches(fixture.runner.pool, fixture.runnerConfig)
        // Holding the target makes both wait for it in a known order once they have taken what
        // comes before it.
        const holder = await fixture.db.pool.connect()
        let cancelling: ReturnType<typeof cancel> | undefined
        let settling: ReturnType<typeof settle> | undefined
        try {
          await holder.query('BEGIN')
          await holder.query('SELECT 1 FROM target WHERE id=$1 FOR UPDATE', [
            fixture.config.targetId,
          ])
          if (first === 'cancel') {
            cancelling = cancel()
            await untilLockWaits(fixture, 1)
            settling = settle()
          } else {
            settling = settle()
            await untilLockWaits(fixture, 1)
            cancelling = cancel()
          }
          await untilLockWaits(fixture, 2)
          // The one that came second waits for the dispatch-decision lock, which both take first.
          // A bigint advisory key shows in `pg_locks` as its high and low 32 bits, with `objsubid` 1.
          const advisory = await fixture.db.pool.query(
            `WITH decision AS (SELECT hashtextextended('manual-dispatch:' || $1, 0) AS key)
             SELECT 1 FROM pg_locks waiting CROSS JOIN decision
              WHERE waiting.locktype = 'advisory' AND NOT waiting.granted
                AND waiting.database = (SELECT oid FROM pg_database WHERE datname = current_database())
                AND waiting.classid = ((decision.key >> 32) & 4294967295)::oid
                AND waiting.objid = (decision.key & 4294967295)::oid
                AND waiting.objsubid = 1`,
            [dispatch.runId],
          )
          assert.strictEqual(advisory.rowCount, 1, first)
          await holder.query('COMMIT')
        } finally {
          // Ends the hold even when an assertion fails first; after the commit it does nothing.
          await holder.query('ROLLBACK')
          holder.release()
        }
        // Well inside the 5 s statement timeout that would otherwise end a lock cycle.
        assert.strictEqual(
          await settlesWithin(Promise.all([cancelling, settling]), 3000),
          true,
          first,
        )
        assert.strictEqual(await settling, 1, first)
        // A cancel that waited behind the settlement finds the run's revision moved on.
        assert.strictEqual((await cancelling).status, first === 'cancel' ? 200 : 412, first)
        assert.deepEqual(await dispatchRow(fixture, dispatch.runId), {
          state: 'finished',
          safe_code: 'dispatch_cancelled',
        })
        assert.strictEqual(await guardHolder(fixture, dispatch.runId), 0)
      } finally {
        await fixture.dispose()
      }
    }
  })

  test('the runner settling a revoked dispatch and a switch taking the target, then the dispatch rows, both finish', async () => {
    const fixture = await manualFixture()
    try {
      const dispatch = await startedDispatch(fixture)
      await requestCancel(fixture, dispatch.runId)
      const targetId = fixture.config.targetId
      const holder = await fixture.db.pool.connect()
      const switcher = await fixture.db.pool.connect()
      try {
        await holder.query('BEGIN')
        await holder.query('SELECT 1 FROM target WHERE id=$1 FOR UPDATE', [targetId])
        // The switch's own order (`switchEffectsDeployment`, `activeManualDispatches`).
        const switching = (async () => {
          await switcher.query('BEGIN')
          await lockTarget(switcher, targetId)
          await shareTargetDispatches(switcher, targetId)
          await switcher.query('COMMIT')
        })()
        await untilLockWaits(fixture, 1)
        const settling = settleRevokedDispatches(fixture.runner.pool, fixture.runnerConfig)
        await untilLockWaits(fixture, 2)
        await holder.query('COMMIT')
        assert.strictEqual(await settlesWithin(Promise.all([switching, settling]), 3000), true)
        assert.strictEqual(await settling, 1)
      } finally {
        await holder.query('ROLLBACK')
        holder.release()
        switcher.release()
      }
      assert.strictEqual(await guardHolder(fixture, dispatch.runId), 0)
    } finally {
      await fixture.dispose()
    }
  })

  test('a chosen link resend or settle waits for the writer, then is claimed', async () => {
    const fixture = await manualFixture({ media: true, fourth: true })
    try {
      for (const choice of LINK_CHOICES) {
        const dispatch = await linkDispatch(fixture, choice)
        assert.deepEqual(
          await attemptDispatch(fixture, dispatch, writer('writer_identity_changed')),
          { kind: 'waiting', reason: 'writer_identity_changed' },
          choice,
        )
        assert.deepEqual(await newestRow(fixture, dispatch.runId), {
          state: 'queued',
          safe_code: 'writer_identity_changed',
        })
        // Another writer's host claim refuses the launch, so the claim shows with no child started.
        const held = await new ExternalGate(fixture.gateRoot).claim()
        try {
          await expect(attemptDispatch(fixture, dispatch, writer('ok'))).rejects.toThrow(
            'apply_interrupted_inspect_original_run',
          )
        } finally {
          await held.releaseAfterReap()
        }
        assert.deepEqual(
          await newestRow(fixture, dispatch.runId),
          { state: 'interrupted', safe_code: 'original_run_inspection_required' },
          choice,
        )
        // Nothing was sent, so the run still offers the same choice and holds its source.
        assert.deepEqual(await sentSince(fixture, dispatch), [])
        assert.strictEqual((await linkEffect(fixture, dispatch.runId)).recovery_action, choice)
        assert.strictEqual(await guardHolder(fixture, dispatch.runId), 1)
      }
    } finally {
      await fixture.dispose()
    }
  })

  test('a cancelled link resend or settle is settled unsent, and the run offers it again', async () => {
    const fixture = await manualFixture({ media: true, fourth: true })
    try {
      for (const choice of LINK_CHOICES) {
        const dispatch = await linkDispatch(fixture, choice)
        await requestCancel(fixture, dispatch.runId)
        assert.strictEqual((await attemptDispatch(fixture, dispatch, writer('ok'))).kind, 'decided')
        assert.deepEqual(
          await newestRow(fixture, dispatch.runId),
          { state: 'finished', safe_code: 'dispatch_cancelled' },
          choice,
        )
        assert.strictEqual((await readRun(fixture, dispatch.runId)).state, 'recovery_required')
        assert.strictEqual((await linkEffect(fixture, dispatch.runId)).recovery_action, choice)
        // The link is still unknown, so nothing may be added from this source yet.
        assert.strictEqual(await guardHolder(fixture, dispatch.runId), 1)
        assert.deepEqual(await sentSince(fixture, dispatch), [])
      }
    } finally {
      await fixture.dispose()
    }
  })

  test('a link settle the run no longer offers is settled, not left queued', async () => {
    const fixture = await manualFixture({ media: true, fourth: true })
    try {
      const cases = [
        { fault: '', state: 'settled_incomplete', offered: null, held: 0 },
        { fault: 'scan_unreadable', state: 'recovery_required', offered: 'verify_effect', held: 1 },
      ]
      for (const { fault, state, offered, held } of cases) {
        // A runner killed with its apply child mid-scan: the next one only inspects the claim, and
        // the operator chooses the settle again before that child records its scan.
        const killed = await linkDispatch(fixture, 'settle_without_link')
        await fixture.db.pool.query(
          "UPDATE manual_dispatch SET state='running' WHERE run_id=$1 AND state='queued'",
          [killed.runId],
        )
        await fixture.fake.fault(fault)
        let again: StartedDispatch | null = null
        await applyInProcess(fixture, killed.runId, {
          recoveryIds: selectedRecoveries(killed),
          checkpoint: async (phase, kind) => {
            if (phase === 'response_received' && kind === 'verify') {
              await attemptDispatch(fixture, killed, writer('ok'))
              again = await chooseLink(fixture, killed.runId, 'settle_without_link')
            }
          },
        })
        await fixture.fake.fault('')
        // The child was killed before its own release of the source.
        await fixture.db.pool.query(
          `UPDATE executor_guard g SET active_run=r.id FROM executor_run r
            WHERE r.id=$1 AND g.target_id=r.target_id AND g.original_key=r.original_key`,
          [killed.runId],
        )
        const dispatch = await servedFromNow(fixture, again!)
        // Whatever the writer check says: nothing will be sent for it.
        const attempt = await attemptDispatch(fixture, dispatch, writer('writer_identity_changed'))
        assert.strictEqual(attempt.kind, 'decided', state)
        assert.deepEqual(await newestRow(fixture, killed.runId), {
          state: 'finished',
          safe_code: 'dispatch_not_offered',
        })
        assert.strictEqual((await readRun(fixture, killed.runId)).state, state)
        assert.strictEqual((await linkEffect(fixture, killed.runId)).recovery_action, offered)
        assert.strictEqual(await guardHolder(fixture, killed.runId), held)
        assert.deepEqual(await sentSince(fixture, dispatch), [])
      }
    } finally {
      await fixture.dispose()
    }
  })

  test('a stopping runner claims nothing, even once the writer check passes', async () => {
    const fixture = await manualFixture()
    try {
      const dispatch = await startedDispatch(fixture)
      assert.deepEqual(
        await attemptDispatch(fixture, dispatch, writer('ok'), fixture.runner.pool, () => true),
        { kind: 'waiting', reason: 'runner_stopping' },
      )
      assert.deepEqual(await dispatchRow(fixture, dispatch.runId), {
        state: 'queued',
        safe_code: null,
      })
      assert.strictEqual((await readRun(fixture, dispatch.runId)).dispatch_waiting, undefined)
      assert.strictEqual(hostClaimed(fixture), false)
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

  test('a dispatch whose settlement lost the database is retried, then only inspected', async () => {
    const fixture = await manualFixture({ media: true, fourth: true })
    try {
      const dispatch = await startedDispatch(fixture)
      // Another writer's host claim refuses the launch, so this apply ends with no child started.
      const held = await new ExternalGate(fixture.gateRoot).claim()
      const lost = losingAfterClaim(fixture)
      try {
        assert.deepEqual(await attemptDispatch(fixture, dispatch, writer('ok'), lost.pool), {
          kind: 'waiting',
          reason: 'database_unavailable',
        })
      } finally {
        await held.releaseAfterReap()
      }
      assert.strictEqual((await dispatchRow(fixture, dispatch.runId)).state, 'running')

      // The host claim is free now, so an attempt that launched again would send.
      assert.strictEqual((await attemptDispatch(fixture, dispatch, writer('ok'))).kind, 'decided')
      assert.deepEqual(await dispatchRow(fixture, dispatch.runId), {
        state: 'interrupted',
        safe_code: 'original_run_inspection_required',
      })
      // It asked InvenTree nothing, so the run keeps its source and offers to carry on.
      assert.strictEqual(await guardHolder(fixture, dispatch.runId), 1)
      const offered = (await readRun(fixture, dispatch.runId)).supported_effects!.map(
        ({ recovery_action }) => recovery_action,
      )
      assert.include(offered, 'resume_effect')
      assert.deepEqual(await sentSince(fixture, dispatch), [])
    } finally {
      await fixture.dispose()
    }
  })

  test('the loop settling cancelled runs leaves a recovery claimed meanwhile its source', async () => {
    const fixture = await manualFixture()
    try {
      const dispatch = await recoveryDispatch(fixture)
      const pass = await listedPass(fixture)
      let held = 0
      const outcome = await attemptDispatch(
        fixture,
        dispatch,
        writer('ok'),
        undefined,
        () => false,
        {
          apply: async () => {
            assert.strictEqual(await pass.finish(), 0)
            held = await guardHolder(fixture, dispatch.runId)
            return applyInProcess(fixture, dispatch.runId, {
              recoveryIds: selectedRecoveries(dispatch),
            })
          },
          release: async () => {},
        },
      )
      assert.strictEqual(held, 1)
      assert.strictEqual(outcome.kind, 'decided')
      assert.deepEqual(await dispatchRow(fixture, dispatch.runId), {
        state: 'finished',
        safe_code: null,
      })
      assert.include(await sentSince(fixture, dispatch), 'POST /api/stock/')
    } finally {
      await fixture.dispose()
    }
  })

  test('inspecting a claimed dispatch releases the source its settled run still holds', async () => {
    const fixture = await manualFixture()
    try {
      const dispatch = await recoveryDispatch(fixture)
      // Claimed, then its apply ended before it sent anything or released its source.
      await fixture.db.pool.query("UPDATE manual_dispatch SET state='running' WHERE run_id=$1", [
        dispatch.runId,
      ])
      assert.strictEqual(await guardHolder(fixture, dispatch.runId), 1)
      assert.strictEqual((await attemptDispatch(fixture, dispatch, writer('ok'))).kind, 'decided')
      assert.strictEqual((await dispatchRow(fixture, dispatch.runId)).state, 'interrupted')
      assert.strictEqual(await guardHolder(fixture, dispatch.runId), 0)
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

  test('executeManualDispatch runs an injected apply in process and settles the dispatch', async () => {
    const fixture = await manualFixture()
    try {
      const dispatch = await startedDispatch(fixture)
      let called: { config: unknown; runId: string; recoveryIds: string[] } | undefined
      const inProcess = inProcessDispatchApply(fixture)
      const snapshot = await executeManualDispatch(
        fixture.runner.pool,
        fixture.runnerConfig,
        dispatch.workflowId,
        dispatch.payload,
        undefined,
        (config, runId, recoveryIds) => {
          called = { config, runId, recoveryIds }
          return inProcess(config, runId, recoveryIds)
        },
      )
      assert.strictEqual(called?.config, fixture.runnerConfig)
      assert.deepEqual(
        { runId: called?.runId, recoveryIds: called?.recoveryIds },
        { runId: dispatch.runId, recoveryIds: [] },
      )
      assert.strictEqual(snapshot.runId, dispatch.runId)
      assert.strictEqual(snapshot.state, 'settled_complete')
      assert.deepEqual(await dispatchRow(fixture, dispatch.runId), {
        state: 'finished',
        safe_code: null,
      })
      assert.strictEqual(await guardHolder(fixture, dispatch.runId), 0)
    } finally {
      await fixture.dispose()
    }
  })
})
