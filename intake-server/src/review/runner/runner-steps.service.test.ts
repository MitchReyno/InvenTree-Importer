import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { ownedProfile } from '#test/support/executor-run.ts'
import { ORIGIN } from '#test/support/fake-executor.ts'
import { dispatchRow, fakeManualRun } from '#test/support/fake-manual-run.ts'
import { applyRunner } from './runner-lock.ts'
import { runnerSteps } from './runner-steps.service.ts'

useSystemClock()

/** A runner whose lock is, or is no longer, on the connection that took it. */
function steps({ holds = true } = {}) {
  const owner = { pid: 41_207, started: '1795592604243857' }
  const run = fakeManualRun({
    dispatches: [dispatchRow({})],
    routes: [
      // `tryLockFenceShared` and `selectLockHolder`
      { match: 'pg_try_advisory_xact_lock_shared', reply: () => [{ taken: true }] },
      { match: 'FROM pg_locks held', reply: () => [holds ? owner : { ...owner, pid: 52_881 }] },
    ],
  })
  const { deploymentId } = run.plan
  const turns: string[] = []
  const made = runnerSteps({
    pool: run.pool,
    config: {
      runnerDatabaseUrl: 'postgresql://runner:x@127.0.0.1:1/intake',
      schedulerDatabaseUrl: 'postgresql://scheduler:x@127.0.0.1:1/intake',
      applyDatabaseUrl: 'postgresql://apply:x@127.0.0.1:1/intake',
      gateRoot: '/nowhere/gate',
      deploymentId,
      profile: ownedProfile(ORIGIN, run.plan),
    },
    fence: {
      process: applyRunner(deploymentId),
      backendPid: owner.pid,
      backendStartMicros: owner.started,
    },
    turns: {
      dispatch: (work) => {
        turns.push('dispatch')
        return work()
      },
    },
    lifecycle: { stopping: () => true, halt: new AbortController().signal },
    checkWriter: async () => undefined,
    work: { apply: () => Promise.reject(new Error('unexpected')), release: async () => {} },
  })
  return { ...run, steps: made, turns }
}

describe('runner-steps.service', () => {
  test('an attempt takes the writer’s turn, and a stopping runner claims nothing', async () => {
    const { steps: made, turns, dispatches } = steps()
    const next = (await made.next())!

    assert.strictEqual(next.id, dispatches()[0]!.id)
    assert.deepEqual(await made.attempt(next), { kind: 'waiting', reason: 'runner_stopping' })
    assert.deepEqual(turns, ['dispatch'])
    assert.strictEqual(dispatches()[0]!.state, 'queued')
  })

  test('only the lock’s holder settles a refused dispatch', async () => {
    for (const holds of [true, false]) {
      const { steps: made, dispatches } = steps({ holds })
      const refused = made.refuse((await made.next())!)

      if (holds) {
        await refused
      } else {
        await expect(refused).rejects.toThrow('apply_runner_lock_lost')
      }
      assert.strictEqual(dispatches()[0]!.state, holds ? 'interrupted' : 'queued')
    }
  })
})
