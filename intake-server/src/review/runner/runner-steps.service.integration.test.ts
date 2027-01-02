import { assert, describe, expect, onTestFinished, test } from 'vitest'
import { database } from '#/db/database.ts'
import { settleRun } from '#/execution/apply.service.ts'
import { ExternalGate, WriterConnection } from '#/execution/ownership.service.ts'
import { lockExclusiveProcess } from '#/workers/process-lock.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { applyInProcess } from '#test/support/in-process-apply.ts'
import {
  dispatchRows,
  guardHolder,
  linkDispatch,
  listedPass,
  readRun,
  recoveryDispatch,
  requestCancel,
  selectRecovery,
  sentSince,
  startedDispatch,
  type StartedDispatch,
} from '#test/support/manual-dispatch.ts'
import { manualFixture, type ManualFixture } from '#test/support/manual.ts'
import { stockCreates } from '#test/support/stock-requests.ts'
import { applyRunner } from './runner-lock.ts'
import { runnerSteps } from './runner-steps.service.ts'
import { settleRevokedDispatches, type DispatchWork } from './runner.service.ts'
import { writerTurns } from './writer-turns.ts'

useSystemClock()

const REFUSED = { state: 'interrupted', safe_code: 'dispatch_refused' }
const INSPECTED = { state: 'interrupted', safe_code: 'original_run_inspection_required' }
const CANCELLED = { state: 'finished', safe_code: 'dispatch_cancelled' }

/** A runner's steps with its lock, applying in this process. */
async function runner(options: { media?: boolean } = {}, applied = async () => {}) {
  const fixture = await manualFixture(options)
  const db = database(fixture.runnerConfig.runnerDatabaseUrl)
  const { deploymentId } = fixture.runnerConfig
  const { owner, fence } = await lockExclusiveProcess(db.pool, applyRunner(deploymentId))
  onTestFinished(async () => {
    owner.release(true)
    await db.close()
    await fixture.dispose()
  })
  const work: DispatchWork = {
    apply: async (_config, { runId, recoveryIds, dispatchId }) => {
      const result = await applyInProcess(fixture, runId, { recoveryIds, dispatchId })
      await applied()
      return result
    },
    release: async (_config, authority) => {
      await settleRun(fixture.apply.pool, authority)
    },
  }
  const steps = runnerSteps({
    pool: db.pool,
    config: fixture.runnerConfig,
    fence,
    turns: writerTurns(),
    lifecycle: { stopping: () => false, halt: new AbortController().signal },
    checkWriter: async () => undefined,
    work,
  })
  /** The next dispatch, settled as one whose attempt failed for good. */
  const refuseNext = async () => steps.refuse((await steps.next())!)
  const pass = () => settleRevokedDispatches(db.pool, fixture.runnerConfig, undefined, work)
  /** Ends the lock's connection at the server, which the runner isn't told of. */
  const endLock = () =>
    fixture.db.pool.query('SELECT pg_terminate_backend($1, 5000)', [fence.backendPid])
  return { fixture, steps, refuseNext, pass, endLock }
}

const latest = async (fixture: ManualFixture, { runId }: StartedDispatch) =>
  (await dispatchRows(fixture, runId)).at(-1)

/** Leaves the run's dispatch as a runner that died during its apply would. */
const claimed = (fixture: ManualFixture, { dispatchId }: StartedDispatch) =>
  fixture.db.pool.query(`UPDATE manual_dispatch SET state='running' WHERE id=$1`, [dispatchId])

describe('runner-steps.service', () => {
  test('a refused start keeps its source, and cancelling ends it with nothing sent', async () => {
    const { fixture, steps, refuseNext, pass } = await runner()
    const dispatch = await startedDispatch(fixture)

    await refuseNext()

    assert.deepEqual(await latest(fixture, dispatch), REFUSED)
    assert.isUndefined(await steps.next(), 'it holds back nothing behind it')
    const shown = await readRun(fixture, dispatch.runId)
    assert.strictEqual(shown.state, 'recovery_required')
    assert.strictEqual(shown.dispatch_state, 'interrupted')
    assert.strictEqual(await guardHolder(fixture, dispatch.runId), 1)
    assert.strictEqual(await pass(), 0, 'nobody cancelled it')

    await requestCancel(fixture, dispatch.runId)
    assert.strictEqual(await pass(), 1)

    assert.deepEqual(await latest(fixture, dispatch), CANCELLED)
    assert.strictEqual((await readRun(fixture, dispatch.runId)).state, 'settled_incomplete')
    assert.strictEqual(await guardHolder(fixture, dispatch.runId), 0)
    assert.deepEqual(await sentSince(fixture, dispatch), [])
  })

  test('a refused resume frees its source, and only a newer cancellation ends it', async () => {
    const { fixture, refuseNext, pass } = await runner()
    // Cancelled once already, before this resume was chosen.
    const resumed = await recoveryDispatch(fixture)
    assert.strictEqual(await guardHolder(fixture, resumed.runId), 1)

    await refuseNext()

    assert.deepEqual(await latest(fixture, resumed), REFUSED)
    assert.strictEqual(await guardHolder(fixture, resumed.runId), 0)
    assert.strictEqual(await pass(), 0)

    await requestCancel(fixture, resumed.runId)
    assert.strictEqual(await pass(), 1)
    assert.deepEqual(await latest(fixture, resumed), CANCELLED)
  })

  test('a resume chosen after the cancellation keeps its source and runs', async () => {
    const { fixture, steps, refuseNext, pass } = await runner()
    const refused = await recoveryDispatch(fixture)
    await refuseNext()
    await requestCancel(fixture, refused.runId)
    const again = await selectRecovery(fixture, refused.runId, refused.lotId)

    assert.strictEqual(await pass(), 0)

    assert.strictEqual(await guardHolder(fixture, again.runId), 1)
    assert.strictEqual((await steps.attempt((await steps.next())!)).kind, 'decided')
    assert.deepEqual(await dispatchRows(fixture, again.runId), [
      REFUSED,
      { state: 'finished', safe_code: null },
    ])
    assert.include(await sentSince(fixture, again), 'POST /api/stock/')
  })

  test('a resume chosen as the pass decides is never ended by it', async () => {
    const { fixture, refuseNext } = await runner()
    const refused = await recoveryDispatch(fixture)
    await refuseNext()
    await requestCancel(fixture, refused.runId)
    const listed = await listedPass(fixture)
    const again = await selectRecovery(fixture, refused.runId, refused.lotId)

    assert.strictEqual(await listed.finish(), 0)

    assert.deepEqual(await dispatchRows(fixture, again.runId), [
      REFUSED,
      { state: 'queued', safe_code: null },
    ])
    assert.strictEqual(await guardHolder(fixture, again.runId), 1)
  })

  test('cancelling an inspected run with an unknown result ends its dispatch and keeps its source', async () => {
    const { fixture, steps, pass } = await runner({ media: true })
    const dispatch = await linkDispatch(fixture, 'resend_link')
    await claimed(fixture, dispatch)
    await steps.recover()
    assert.deepEqual(await latest(fixture, dispatch), INSPECTED)

    await requestCancel(fixture, dispatch.runId)
    assert.strictEqual(await pass(), 1)

    assert.deepEqual(await latest(fixture, dispatch), CANCELLED)
    assert.strictEqual((await readRun(fixture, dispatch.runId)).state, 'recovery_required')
    assert.strictEqual(await guardHolder(fixture, dispatch.runId), 1)
  })

  test('a host claim left behind keeps a dispatch queued until it is cleared', async () => {
    const { fixture, steps } = await runner()
    const dispatch = await startedDispatch(fixture)
    const next = (await steps.next())!
    const left = await new ExternalGate(fixture.gateRoot).claim()
    // An earlier wait for the writer, whose check passes now.
    await fixture.db.pool.query(
      `UPDATE manual_dispatch SET safe_code='server_version_unreadable' WHERE id=$1`,
      [dispatch.dispatchId],
    )

    assert.deepEqual(await steps.attempt(next), { kind: 'waiting', reason: 'writer_claim_held' })
    assert.deepEqual(await latest(fixture, dispatch), { state: 'queued', safe_code: null })

    await left.releaseAfterReap()
    assert.strictEqual((await steps.attempt(next)).kind, 'decided')
  })

  test('nothing claimed is inspected while an apply child holds the writer', async () => {
    const { fixture, steps } = await runner()
    const dispatch = await startedDispatch(fixture)
    await claimed(fixture, dispatch)
    const child = new WriterConnection(fixture.runnerConfig.applyDatabaseUrl)
    try {
      await child.acquire(fixture.runnerConfig.deploymentId)
      await expect(steps.recover()).rejects.toThrow('apply_writer_busy')
      assert.strictEqual((await latest(fixture, dispatch))!.state, 'running')
    } finally {
      await child.close()
    }

    await steps.recover()
    assert.deepEqual(await latest(fixture, dispatch), INSPECTED)
  })

  test('a claimed dispatch whose command is damaged is settled for the operator', async () => {
    const { fixture, steps } = await runner()
    const dispatch = await startedDispatch(fixture)
    await claimed(fixture, dispatch)
    await fixture.db.pool.query('ALTER TABLE command DISABLE TRIGGER USER')
    await fixture.db.pool.query(`UPDATE command SET handler_version='bench-stock/0'`)

    await steps.recover()

    assert.deepEqual(await latest(fixture, dispatch), INSPECTED)
  })

  test('a runner whose lock is gone neither claims, settles nor inspects', async () => {
    const { fixture, steps, endLock } = await runner()
    const waiting = await startedDispatch(fixture)
    const left = await startedDispatch(fixture)
    await claimed(fixture, left)
    const next = (await steps.next())!
    await endLock()

    for (const step of [
      () => steps.attempt(next),
      () => steps.refuse(next),
      () => steps.recover(),
    ]) {
      await expect(step()).rejects.toThrow('apply_runner_lock_lost')
    }

    assert.strictEqual((await latest(fixture, waiting))!.state, 'queued')
    assert.strictEqual((await latest(fixture, left))!.state, 'running')
    assert.isEmpty(await stockCreates(fixture))
  })

  for (const [who, replaced, expected] of [
    ['no runner has it since', false, 'finished'],
    ['another runner has it', true, 'running'],
  ] as const) {
    test(`a lock lost during apply, and ${who}`, async () => {
      let during = async () => {}
      const { fixture, steps, endLock } = await runner({}, () => during())
      const { pool } = fixture.runner
      during = async () => {
        await endLock()
        if (replaced) {
          const process = applyRunner(fixture.runnerConfig.deploymentId)
          const { owner } = await lockExclusiveProcess(pool, process)
          onTestFinished(() => owner.release(true))
        }
      }
      const dispatch = await startedDispatch(fixture)

      const attempt = steps.attempt((await steps.next())!).then(
        ({ kind }) => kind,
        (error: Error) => error.message,
      )

      assert.strictEqual(await attempt, replaced ? 'apply_runner_lock_lost' : 'decided')
      assert.strictEqual((await latest(fixture, dispatch))!.state, expected)
    })
  }
})
