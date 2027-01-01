import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { fork, execFile, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { until } from '@invimport/test-kit/io'
import { executorFixture } from '#test/support/executor.ts'
import { executorTransaction as transaction } from '#/execution/transaction.ts'
import { selectRecovery, snapshot } from '#/execution/authority.service.ts'
import { WriterConnection } from '#/execution/ownership.service.ts'
import { startApply } from '#/execution/supervisor.ts'
import { verifyKnownStock } from '#/execution/verification.service.ts'

useSystemClock()

describe('executor-dbos', () => {
  async function reap(child: ChildProcess) {
    if (child.exitCode !== null || child.signalCode !== null) return
    const exit = once(child, 'exit')
    child.kill('SIGKILL')
    await exit
  }

  test(
    'physical SIGKILL after intent/result: no retry for unknown, confirmed result survives and yields original stock PK',
    { timeout: 30000 },
    async () => {
      for (const phase of ['intent_committed', 'result_committed'] as const) {
        const f = await executorFixture()
        let child: ChildProcess | undefined
        const claim = await f.gate.claim()
        try {
          const run = await f.reserve()
          child = fork(
            fileURLToPath(
              new URL('../../tests/support/workers/executor-worker.ts', import.meta.url),
            ),
            [],
            {
              execArgv: ['--import', 'tsx'],
              env: { PATH: process.env.PATH },
              stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
            },
          )
          const messages: { kind: string }[] = []
          child.on('message', (value) => messages.push(value as { kind: string }))
          child.send({
            databaseUrl: f.db.url,
            gateRoot: f.root,
            claimToken: claim.token,
            runId: run.runId,
            profile: f.profile,
            recoveryIds: [],
            pause: phase,
            pauseKind: 'create_stock',
          })
          await until(
            'writer paused',
            async () => messages,
            (value) => value.some((row) => row.kind === 'paused'),
            { timeoutMs: 10_000 },
          )
          await reap(child)
          child = undefined
          await claim.releaseAfterReap()
          const output = await f.apply(run.runId)
          assert.strictEqual(
            output.state,
            phase === 'intent_committed' ? 'recovery_required' : 'settled_complete',
          )
          assert.deepEqual(output.confirmedStockIds, phase === 'intent_committed' ? [] : ['7101'])
          assert.strictEqual(
            (await f.fake.records()).filter((row) => row.method === 'POST').length,
            phase === 'intent_committed' ? 0 : 1,
          )
        } finally {
          if (child) {
            await reap(child)
            await claim.releaseAfterReap()
          }
          await f.dispose()
        }
      }
    },
  )

  test(
    'original physical child survives dedicated PG connection loss; host exclusion blocks replacement until reaped',
    { timeout: 30000 },
    async () => {
      const f = await executorFixture()
      const claim = await f.gate.claim()
      let child: ChildProcess | undefined
      try {
        const run = await f.reserve()
        child = fork(
          fileURLToPath(new URL('../../tests/support/workers/executor-worker.ts', import.meta.url)),
          [],
          {
            execArgv: ['--import', 'tsx'],
            env: { PATH: process.env.PATH },
            stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
          },
        )
        const messages: { kind: string; pid?: number }[] = []
        child.on('message', (value) => messages.push(value as { kind: string; pid?: number }))
        child.send({
          databaseUrl: f.db.url,
          gateRoot: f.root,
          claimToken: claim.token,
          runId: run.runId,
          profile: f.profile,
          recoveryIds: [],
          pause: 'intent_committed',
          pauseKind: 'create_stock',
        })
        await until(
          'writer paused',
          async () => messages,
          (value) => value.some((row) => row.kind === 'paused'),
          { timeoutMs: 10_000 },
        )
        const pid = messages.find((row) => row.kind === 'writer')!.pid
        assert.strictEqual(
          (await f.db.pool.query('SELECT pg_terminate_backend($1) AS terminated', [pid])).rows[0]
            .terminated,
          true,
        )
        // Advisory lock is demonstrably available while the old OS process is still alive.
        const other = new WriterConnection(f.db.url)
        try {
          await other.acquire(f.plan.deploymentId)
          await other.check()
        } finally {
          await other.close()
        }
        assert.strictEqual(child.exitCode, null)
        await expect(
          startApply({
            databaseUrl: f.db.url,
            gateRoot: f.root,
            runId: run.runId,
            profile: f.profile,
          }),
        ).rejects.toThrow(/EEXIST/)
        assert.strictEqual(
          (await f.fake.records()).filter((row) => row.method === 'POST').length,
          0,
        )
        const exit = once(child, 'exit')
        child.send({ kind: 'continue' })
        await exit
        child = undefined
        await claim.releaseAfterReap()
        // No send happened: positive original-process pre-dispatch refusal is retained.
        assert.strictEqual((await snapshot(f.db.pool, run.runId)).operations[0].certainty, 'none')
        const recovery = await transaction(f.db.pool, (client) =>
          selectRecovery(client, run.runId, f.plan.operations[0].operationKey, f.authority.actor),
        )
        const restarted = await startApply({
          databaseUrl: f.db.url,
          gateRoot: f.root,
          runId: run.runId,
          profile: f.profile,
          recoveryIds: [recovery],
        })
        assert.deepEqual((await restarted.completed).confirmedStockIds, ['7101'])
        const input = {
          runId: run.runId,
          operationKey: f.plan.operations[0].operationKey,
          actorId: f.authority.actor,
        }
        const attempts = (
          await f.db.pool.query(
            `SELECT i.attempt,r.outcome,e.certainty,e.remote_pk FROM executor_intent i JOIN executor_result r ON r.intent_id=i.id JOIN executor_effect e ON e.intent_id=i.id WHERE i.kind='create_stock' ORDER BY i.attempt`,
          )
        ).rows
        assert.deepEqual(attempts, [
          { attempt: 1, outcome: 'proven_not_sent', certainty: 'none', remote_pk: null },
          { attempt: 2, outcome: 'response', certainty: 'confirmed', remote_pk: '7101' },
        ])
        const matching = await verifyKnownStock(f.db.pool, f.profile, input)
        assert.strictEqual(matching.remotePk, '7101')
        assert.strictEqual(matching.outcome, 'matches')
        await f.db.pool.query("UPDATE fake_stock SET quantity='0' WHERE pk=7101")
        assert.strictEqual(
          (await verifyKnownStock(f.db.pool, f.profile, input)).outcome,
          'missing_or_changed',
        )
        await f.db.pool.query('DELETE FROM fake_stock WHERE pk=7101')
        assert.strictEqual(
          (await verifyKnownStock(f.db.pool, f.profile, input)).outcome,
          'missing_or_changed',
        )
        assert.deepEqual((await f.apply(run.runId)).confirmedStockIds, ['7101'])
        await expect(f.reserve(f.reservation())).rejects.toThrow(
          /original_contribution_already_approved/,
        )
        assert.deepEqual(
          (
            await f.db.pool.query(
              `SELECT v.effect_intent_id,e.remote_pk,v.outcome FROM executor_verification v JOIN executor_effect e ON e.intent_id=v.effect_intent_id JOIN executor_intent i ON i.id=v.intent_id ORDER BY i.attempt`,
            )
          ).rows.map((row) => [row.remote_pk, row.outcome]),
          [
            ['7101', 'matches'],
            ['7101', 'missing_or_changed'],
            ['7101', 'missing_or_changed'],
          ],
        )
        assert.strictEqual(
          (await f.fake.records()).filter((row) => row.path === '/api/stock/7101/').length,
          3,
        )
        assert.deepEqual(await f.fake.stocks(), [])
        assert.strictEqual(
          (await f.fake.records()).filter((row) => row.method === 'POST').length,
          1,
        )
      } finally {
        if (child) {
          await reap(child)
          await claim.releaseAfterReap()
        }
        await f.dispose()
      }
    },
  )

  test(
    'supervisor SIGKILL while original physical child HTTP remains in flight: retained non-stealable host claim, exactly one stock',
    { timeout: 30000 },
    async () => {
      const f = await executorFixture()
      let supervisor: ChildProcess | undefined, physicalPid: number | undefined
      const processState = async () => {
        if (!physicalPid) return ''
        try {
          return (
            await promisify(execFile)('ps', ['-o', 'stat=', '-p', String(physicalPid)])
          ).stdout.trim()
        } catch {
          return ''
        }
      }
      try {
        const run = await f.reserve()
        await f.fake.fault('hold_response')
        supervisor = fork(
          fileURLToPath(
            new URL('../../tests/support/workers/executor-supervisor.ts', import.meta.url),
          ),
          [],
          {
            execArgv: ['--import', 'tsx'],
            env: { PATH: process.env.PATH },
            stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
          },
        )
        supervisor.on('message', (value: { kind: string; pid: number }) => {
          if (value.kind === 'physical_child') physicalPid = value.pid
        })
        supervisor.send({
          databaseUrl: f.db.url,
          gateRoot: f.root,
          runId: run.runId,
          profile: f.profile,
        })
        await until(
          'one fake stock',
          () => f.fake.stocks(),
          (value) => value.length === 1,
          { timeoutMs: 10_000 },
        )
        assert.ok(physicalPid)
        await reap(supervisor)
        supervisor = undefined
        assert.notStrictEqual(await processState(), '')
        await expect(
          startApply({
            databaseUrl: f.db.url,
            gateRoot: f.root,
            runId: run.runId,
            profile: f.profile,
          }),
        ).rejects.toThrow(/EEXIST/)
        await f.fake.fault('none')
        await until(
          'physical writer exited',
          processState,
          (value) => value === '' || value.startsWith('Z'),
          { timeoutMs: 10_000 },
        )
        assert.strictEqual(
          (await f.fake.records()).filter((row) => row.method === 'POST').length,
          1,
        )
        assert.deepEqual(
          (await f.fake.stocks()).map((row) => row.pk),
          ['7101'],
        )
        // Even AFTER orphan exit, no timeout/PID check steals the parent's retained claim.
        await expect(
          startApply({
            databaseUrl: f.db.url,
            gateRoot: f.root,
            runId: run.runId,
            profile: f.profile,
          }),
        ).rejects.toThrow(/EEXIST/)
      } finally {
        if (supervisor) await reap(supervisor)
        await f.fake.fault('none')
        if (physicalPid)
          await until(
            'physical writer exited',
            processState,
            (value) => value === '' || value.startsWith('Z'),
            { timeoutMs: 10_000 },
          )
        await f.dispose()
      }
    },
  )
})
