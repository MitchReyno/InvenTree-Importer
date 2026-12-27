import { canonical } from '@invimport/contracts/json'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import { cancelRun, selectRecovery, type StockSnapshot } from '#/execution/authority.service.ts'
import { DISPATCH_QUEUE, RECOVERY_KIND, recoveryWorkflowId } from '#/review/recovery-command.ts'
import { ownedProfile } from '#test/support/executor-run.ts'
import { fenceTarget, journalCreate, ORIGIN, RUN } from '#test/support/fake-executor.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { onCreate } from '#test/support/fake-inventory.ts'
import { captureLogs } from '#test/support/logs.ts'
import { dispatchRow, fakeManualRun } from '#test/support/fake-manual-run.ts'
import { recordFilesRound } from '#test/support/record-files-round.ts'
import {
  attemptManualDispatch,
  dispatchManualCommands,
  executeManualDispatch,
  settleRevokedDispatches,
  type DispatchWork,
  type ManualRunnerConfig,
} from './runner.service.ts'

const [FIRST, SECOND] = [testId('c', 1), testId('c', 2)]
const MISMATCH = 'manual_dispatch_binding_mismatch'

/** A dispatch waiting for the runner, whose applies and source releases are only recorded. */
function runner(
  dispatch: Parameters<typeof dispatchRow>[0] = {},
  { verifyOnly = false, complete = false } = {},
) {
  const run = fakeManualRun({ dispatches: [dispatchRow(dispatch)] })
  const { plan, pool, tables } = run
  if (complete) {
    journalCreate(tables, FIRST, { id: testId('9', 1) })
    journalCreate(tables, SECOND, { id: testId('9', 2), remotePk: '7102' })
  }
  const config: ManualRunnerConfig = {
    runnerDatabaseUrl: 'postgresql://runner:x@127.0.0.1:1/intake',
    schedulerDatabaseUrl: 'postgresql://scheduler:x@127.0.0.1:1/intake',
    applyDatabaseUrl: 'postgresql://apply:x@127.0.0.1:1/intake',
    gateRoot: '/nowhere/gate',
    deploymentId: plan.deploymentId,
    profile: ownedProfile(ORIGIN, plan),
    ...(verifyOnly ? { verifyOnly: true as const } : {}),
  }
  const command = tables.command![0]!
  const released: string[] = []
  const attempt = ({
    payload = JSON.parse(String(command.payload_bytes)) as unknown,
    checkWriter = async () => undefined as void,
    stopping = true,
    changes = {} as Partial<ManualRunnerConfig>,
    apply = refusing('apply_unexpected') as DispatchWork['apply'],
    using = pool,
  } = {}) =>
    attemptManualDispatch(
      using,
      { ...config, ...changes },
      command.workflow_id as string,
      payload,
      checkWriter,
      () => stopping,
      {
        apply,
        release: async (_config, { runId }) => {
          released.push(runId)
        },
      },
    )
  const latest = () => run.dispatches()[0]!
  return { ...run, config, command, attempt, latest, released }
}

const refusing = (message: string, code?: string) => async () => {
  throw Object.assign(new Error(message), code ? { code } : {})
}

useSystemClock()

describe('runner.service', () => {
  describe('an attempt that cannot start yet', () => {
    test('leaves the dispatch queued, and says once why the writer is not ready', async () => {
      const { attempt, events, latest } = runner()
      const checkWriter = refusing('writer_identity_unreadable')
      const waiting = { kind: 'waiting', reason: 'writer_identity_unreadable' } as const

      assert.deepEqual(await attempt({ checkWriter }), waiting)
      assert.deepEqual(await attempt({ checkWriter }), waiting)

      assert.deepInclude(latest(), { state: 'queued', safe_code: 'writer_identity_unreadable' })
      assert.lengthOf(events(), 1, 'the repeated wait is not published again')
    })

    test('does not record a database it lost, or a stop it saw', async () => {
      for (const [options, reason] of [
        [{ checkWriter: refusing('lost', 'ECONNREFUSED') }, 'database_unavailable'],
        [{ stopping: true }, 'runner_stopping'],
      ] as const) {
        const { attempt, events, latest } = runner()

        assert.deepEqual(await attempt(options), { kind: 'waiting', reason })
        assert.deepInclude(latest(), { state: 'queued', safe_code: null })
        assert.lengthOf(events(), 0)
      }
    })

    test('fails for good when the writer is refused, or the caller will not wait', async () => {
      const { attempt, command, config, latest, pool } = runner()

      await expect(attempt({ checkWriter: refusing('writer_identity_refused') })).rejects.toThrow(
        'writer_identity_refused',
      )
      await expect(
        executeManualDispatch(
          pool,
          config,
          'manual:none',
          JSON.parse(String(command.payload_bytes)),
        ),
      ).rejects.toThrow('manual_dispatch_authority_missing')
      assert.strictEqual(latest().state, 'queued')
    })
  })

  test('a dispatch is taken only for exactly the run, target and command it was made for', async () => {
    const payload = (change: object) => ({
      payload: {
        ...JSON.parse(String(runner().command.payload_bytes)),
        ...change,
      } as unknown,
    })
    const profile = runner().config.profile
    for (const options of [
      payload({ approvalId: testId('a', 9) }),
      payload({ planDigest: '0'.repeat(64) }),
      payload({ extra: 'x' }),
      { payload: null },
      { payload: { runId: 7 } },
      { changes: { deploymentId: testId('b', 9) } },
      { changes: { profile: { ...profile, targetId: testId('b', 9) } } },
      { changes: { profile: { ...profile, contextId: testId('b', 9) } } },
    ]) {
      const { attempt, latest } = runner()
      await expect(attempt(options), JSON.stringify(options)).rejects.toThrow(MISMATCH)
      assert.deepInclude(latest(), { state: 'queued', safe_code: null })
    }
    for (const change of [
      { actor_id: testId('a', 9) },
      { handler_version: 'bench-stock/0' },
      { queue_name: 'other' },
      { kind: RECOVERY_KIND },
    ]) {
      const { attempt, command } = runner()
      const payload = JSON.parse(String(command.payload_bytes)) as unknown
      Object.assign(command, change)
      // Loading the run checks its original command as well, and comes first.
      await expect(attempt({ payload }), JSON.stringify(change)).rejects.toThrow('mismatch')
    }
  })

  test('a recovery is taken only under its own command, naming its own selections', async () => {
    const recovering = async () => {
      const { client, tables, ...rest } = runner({ state: 'finished' })
      journalCreate(tables, FIRST, { id: testId('9', 1) })
      const recoveryId = await selectRecovery(client, RUN.runId, SECOND, RUN.actorId)
      const commandId = testId('7', 90)
      const row = dispatchRow({ sequence: 2, recoveryIds: [recoveryId], commandId })
      const payload = {
        runId: RUN.runId,
        approvalId: RUN.approvalId,
        planDigest: (tables.executor_approval![0]!.plan_digest as Buffer).toString('hex'),
        dispatchId: row.id,
        recoveryIds: [recoveryId],
      }
      const bytes = Buffer.from(canonical(payload))
      const workflow_id = recoveryWorkflowId(row.id as string)
      const command = {
        ...tables.command![0]!,
        id: commandId,
        kind: RECOVERY_KIND,
        queue_name: DISPATCH_QUEUE,
        workflow_id,
        payload_bytes: bytes,
        payload_digest: sha256(bytes),
      }
      tables.manual_dispatch!.push(row)
      tables.command!.push(command)
      const attempt = () =>
        attemptManualDispatch(
          rest.pool,
          rest.config,
          command.workflow_id,
          payload,
          async () => undefined,
          () => true,
        )
      return { attempt, command, row }
    }

    const good = await recovering()
    assert.deepEqual(await good.attempt(), { kind: 'waiting', reason: 'runner_stopping' })

    const renamed = await recovering()
    renamed.command.kind = 'apply'
    await expect(renamed.attempt()).rejects.toThrow(MISMATCH)

    const swapped = await recovering()
    const other = Buffer.from(canonical([testId('8', 9)]))
    Object.assign(swapped.row, { recovery_bytes: other, recovery_digest: sha256(other) })
    await expect(swapped.attempt()).rejects.toThrow(MISMATCH)
  })

  describe('a dispatch already claimed', () => {
    test('is only inspected: a finished run finishes it, any other is left to the operator', async () => {
      for (const [complete, expected] of [
        [true, { state: 'finished', safe_code: null }],
        [false, { state: 'interrupted', safe_code: 'original_run_inspection_required' }],
      ] as const) {
        const { attempt, events, latest, released } = runner({ state: 'running' }, { complete })

        const outcome = await attempt({ stopping: false })

        assert.strictEqual(outcome.kind, 'decided')
        assert.deepInclude(latest(), expected)
        assert.lengthOf(events(), 1)
        assert.deepEqual(released, [RUN.runId], 'its apply may have ended before its own release')
      }
    })

    test('is finished when every step it didn’t make never will be', async () => {
      for (const [status, expected] of [
        [400, { state: 'finished', safe_code: null }],
        [500, { state: 'interrupted', safe_code: 'original_run_inspection_required' }],
      ] as const) {
        const round = await recordFilesRound({
          instead: onCreate('create_stock', { status, body: {} }),
          dispatch: { state: 'running' },
        })
        const [command] = round.tables.command!

        const outcome = await attemptManualDispatch(
          round.pool,
          round.pass.config,
          command!.workflow_id as string,
          JSON.parse(String(command!.payload_bytes)),
          async () => undefined,
          () => false,
          { apply: refusing('apply_unexpected'), release: async () => undefined },
        )

        assert.strictEqual(outcome.kind, 'decided')
        assert.deepInclude(round.dispatches()[0], expected, String(status))
      }
    })

    test('stays as it was settled', async () => {
      const { attempt, events, latest, released } = runner({
        state: 'interrupted',
        safeCode: 'why',
      })

      assert.strictEqual((await attempt({ stopping: false })).kind, 'decided')
      assert.deepInclude(latest(), { state: 'interrupted', safe_code: 'why' })
      assert.lengthOf(events(), 0)
      assert.deepEqual(released, [])
    })
  })

  describe('a launched dispatch', () => {
    const RESULT = { state: 'settled_complete' } as StockSnapshot
    const INTERRUPTED = 'apply_interrupted_inspect_original_run'

    test('is finished with what its apply returned', async () => {
      const { attempt, latest, released } = runner()
      const applied = await attempt({ stopping: false, apply: async () => RESULT })

      assert.deepEqual(applied, { kind: 'decided', result: RESULT })
      assert.deepInclude(latest(), { state: 'finished', safe_code: null })
      assert.deepEqual(released, [], 'apply released it')
    })

    test('whose apply failed is settled by its journal, and its settled source released', async () => {
      for (const [complete, state] of [
        [true, 'finished'],
        [false, 'interrupted'],
      ] as const) {
        const { attempt, latest, released, tables } = runner()
        const apply = async () => {
          if (complete) {
            journalCreate(tables, FIRST, { id: testId('9', 1) })
            journalCreate(tables, SECOND, { id: testId('9', 2), remotePk: '7102' })
          }
          throw new Error('child_killed')
        }

        await expect(attempt({ stopping: false, apply })).rejects.toThrow(INTERRUPTED)
        assert.strictEqual(latest().state, state)
        assert.deepEqual(released, [RUN.runId])
      }
    })

    test('that cannot be settled waits, is logged, and is never launched again', async (t) => {
      const logs = captureLogs(t)
      for (const fails of [false, true]) {
        const { attempt, latest, pool } = runner()
        let launches = 0
        const apply = async () => {
          launches += 1
          if (fails) {
            throw new Error('child_killed')
          }
          return RESULT
        }
        const losing = new Proxy(pool, {
          get: (target, name) =>
            name === 'connect' && launches
              ? refusing('connect ECONNREFUSED', 'ECONNREFUSED')
              : Reflect.get(target, name, target),
        })
        assert.deepEqual(await attempt({ stopping: false, apply, using: losing }), {
          kind: 'waiting',
          reason: 'database_unavailable',
        })
        const record = logs.records
          .filter(({ event }) => event === 'manual_dispatch_settle_failed')
          .at(-1)
        assert.deepInclude(record, { run_id: RUN.runId, dispatch_id: latest().id })
        assert.strictEqual('apply_error' in record!, fails)
        assert.strictEqual(latest().state, 'running')

        assert.strictEqual((await attempt({ stopping: false, apply })).kind, 'decided')
        assert.strictEqual(launches, 1)
        assert.strictEqual(latest().state, 'interrupted')
      }
    })
  })

  test('a launched dispatch whose journal cannot be inspected is left to the operator', async (t) => {
    const logs = captureLogs(t)
    const { attempt, command, latest } = runner()
    const apply = async () => {
      command.payload_digest = Buffer.alloc(32)
      throw new Error('child_killed')
    }

    await expect(attempt({ stopping: false, apply })).rejects.toThrow(
      'apply_interrupted_inspect_original_run',
    )
    assert.deepInclude(latest(), {
      state: 'interrupted',
      safe_code: 'original_run_inspection_required',
    })
    assert.lengthOf(
      logs.records.filter(({ event }) => event === 'manual_dispatch_settle_failed'),
      1,
    )
  })

  describe('a verify-only runner', () => {
    test('serves nothing until its target has switched', async () => {
      const { attempt, latest } = runner({}, { verifyOnly: true })

      await expect(attempt()).rejects.toThrow('verification_only_runner_not_switched')
      assert.strictEqual(latest().state, 'queued')
    })

    test('then settles a dispatch that would write, without starting it', async () => {
      const { attempt, events, latest, tables } = runner({}, { verifyOnly: true })
      fenceTarget(tables, { switched: true })

      assert.strictEqual((await attempt({ stopping: false })).kind, 'decided')
      assert.deepInclude(latest(), { state: 'interrupted', safe_code: 'verification_only_runner' })
      assert.lengthOf(events(), 1)
    })
  })

  test('one pass delivers the queue’s oldest commands, and no more than ten', async () => {
    const { config, pool, queries } = runner()
    const undelivered = queries.length
    const sent: string[] = []
    const scheduler = {
      enqueue: async ({ workflowID }: { workflowID: string }) => {
        sent.push(workflowID)
      },
      getWorkflow: async () => null,
    }

    assert.strictEqual(await dispatchManualCommands(pool, scheduler as never, config), 1)

    assert.deepEqual(sent, [`stock:${RUN.runId}`])
    const listed = queries.slice(undelivered).find(({ text }) => text.includes('limit'))!
    assert.strictEqual(listed.values.at(-1), 10)
    assert.strictEqual(
      await dispatchManualCommands(pool, scheduler as never, {
        ...config,
        deploymentId: testId('b', 9),
      }),
      0,
      'another deployment’s are left to its own runner',
    )
  })

  // Settling a cancelled dispatch opens the apply database, so the functional tests prove it.
  describe('a pass over cancelled dispatches', () => {
    /** One cancelled run's queued dispatch, as the pass's own statement lists it. */
    async function cancelled() {
      const seen: unknown[] = []
      const run = runner()
      await cancelRun(run.client, RUN.runId, RUN.actorId)
      const { pool } = fakeManualRun({
        dispatches: run.tables.manual_dispatch,
        tables: run.tables,
        routes: [
          // `selectCancelledQueuedDispatches`
          {
            match: /from "manual_dispatch" .* exists \(select/,
            reply: ([deployment, target, context, state, after, limit]) => {
              const { manual_dispatch, manual_prepare_command, executor_cancel } = run.tables
              const [command] = manual_prepare_command!
              const ours =
                command!.deployment_id === deployment &&
                command!.target_id === target &&
                command!.context_id === context
              return manual_dispatch!
                .filter((row) => ours && row.state === state)
                .filter((row) => Number(row.sequence) > Number(after))
                .filter((row) => executor_cancel!.some((found) => found.run_id === row.run_id))
                .sort((a, b) => Number(a.sequence) - Number(b.sequence))
                .slice(0, limit as number)
                .map((row) => [row.id, row.command_id, row.sequence])
            },
          },
        ],
      })
      const failures = {
        failed: (id: string) => seen.push(['failed', id]),
        succeeded: (id: string) => seen.push(['succeeded', id]),
        gone: () => {},
      }
      return { ...run, failures, pool, seen }
    }

    test('reports one it cannot read and goes on, unless nobody is told', async () => {
      const { command, config, failures, latest, pool, seen } = await cancelled()
      // Its command was changed, so nothing about the dispatch can be trusted.
      command.payload_digest = sha256('other')

      assert.strictEqual(await settleRevokedDispatches(pool, config, failures), 0)
      assert.deepEqual(seen, [['failed', latest().id]])
      assert.strictEqual(latest().state, 'queued')
      await expect(settleRevokedDispatches(pool, config)).rejects.toThrow('retained_bytes_corrupt')
    })
  })
})
