import type { ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { assert, describe, expect, onTestFinished, test } from 'vitest'
import { until } from '@invimport/test-kit/io'
import { ExternalGate, WriterConnection } from '#/execution/ownership.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import {
  chooseEffect,
  dispatchRow,
  hostClaimed,
  readRun,
  startedDispatch,
  type StartedDispatch,
} from '#test/support/manual-dispatch.ts'
import { manualProcess } from '#test/support/manual-process.ts'
import { barcodeLinks, stockCreates } from '#test/support/stock-requests.ts'

useSystemClock()

type Process = Awaited<ReturnType<typeof manualProcess>>

/** A web process, whose runners a test starts, and which ends with every one of them. */
async function processes() {
  const fixture = await manualProcess()
  const runners: ChildProcess[] = []
  onTestFinished(async () => {
    for (const runner of runners) {
      runner.kill('SIGKILL')
    }
    await fixture.dispose()
  })
  await fixture.startWeb()
  const startRunner = async () => {
    try {
      await fixture.startRunner()
    } finally {
      runners.push(fixture.runnerChild!)
    }
    return fixture.runnerChild!
  }
  return { fixture, startRunner }
}

/** Keeps InvenTree from answering the next stock create until `answer`. */
async function unansweredCreate(fixture: Process) {
  const client = await fixture.db.pool.connect()
  await client.query('BEGIN')
  await client.query('LOCK TABLE fake_stock IN SHARE MODE')
  let held = true
  const answer = async () => {
    if (held) {
      held = false
      await client.query('COMMIT')
      client.release()
    }
  }
  onTestFinished(answer)
  const asked = () =>
    until(
      'a stock create is waiting for its answer',
      async () =>
        (
          await fixture.db.pool.query(
            // Other tests' databases are on the same server.
            `SELECT 1 FROM pg_locks WHERE NOT granted AND relation='fake_stock'::regclass
               AND database=(SELECT oid FROM pg_database WHERE datname=current_database())`,
          )
        ).rowCount,
      (waiting) => Boolean(waiting),
    )
  return { answer, asked }
}

const state = async (fixture: Process, { runId }: StartedDispatch) =>
  (await dispatchRow(fixture, runId)).state

const settled = (fixture: Process, dispatch: StartedDispatch) =>
  until(
    'the dispatch is settled',
    () => state(fixture, dispatch),
    (value) => value === 'finished' || value === 'interrupted',
  )

/** Waits until the runner last started has said why it waits. */
const logged = (fixture: Process, reason: string) =>
  until(
    `the runner waits: ${reason}`,
    async () => fixture.runnerStderr,
    (output) => output.includes(reason),
  )

/** The writer's lock, taken as an apply child takes it once the one before has ended. */
async function writerOnceFree(fixture: Process) {
  const { applyDatabaseUrl, deploymentId } = fixture.runnerConfig
  const taken = await until(
    'the earlier apply has ended',
    async () => {
      const writer = new WriterConnection(applyDatabaseUrl)
      try {
        await writer.acquire(deploymentId)
        return writer
      } catch {
        await writer.close()
        return null
      }
    },
    (writer) => writer !== null,
  )
  onTestFinished(() => taken!.close())
  return taken!
}

/** Ends the connection that holds the runner's lock. */
async function endLockConnection(fixture: Process) {
  const ended = await fixture.db.pool.query(
    `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
     WHERE usename=$1 AND pid IN (SELECT pid FROM pg_locks WHERE locktype='advisory')`,
    [fixture.runner.name],
  )
  assert.strictEqual(ended.rowCount, 1)
}

describe('runner-main', () => {
  test(
    'a runner killed as its apply sends is followed by one that inspects it once the writer is free',
    { timeout: 90_000 },
    async () => {
      const { fixture, startRunner } = await processes()
      const create = await unansweredCreate(fixture)
      const dispatch = await startedDispatch(fixture)
      const killed = await startRunner()
      await create.asked()

      killed.kill('SIGKILL')
      await create.answer()
      // Its child keeps the writer's lock until it ends. Held here next, so the wait isn't a race.
      const writer = await writerOnceFree(fixture)
      await startRunner()
      await logged(fixture, 'apply_writer_busy')
      assert.strictEqual(await state(fixture, dispatch), 'running', 'its apply may still send')

      await writer.close()
      await settled(fixture, dispatch)
      assert.lengthOf(await stockCreates(fixture), 1)
      assert.isTrue(hostClaimed(fixture), 'the killed runner never gave its host claim back')

      // The operator clears that claim and resumes what is left.
      const left = (await readRun(fixture, dispatch.runId)).supported_effects!.find(
        ({ recovery_action }) => recovery_action,
      )
      assert.isDefined(left)
      await rm(join(fixture.runnerConfig.gateRoot, 'writer'), { recursive: true })
      await chooseEffect(fixture, dispatch.runId, left!)
      await until(
        'the run is complete',
        async () => (await readRun(fixture, dispatch.runId)).state,
        (value) => value === 'settled_complete',
      )
      assert.lengthOf(await stockCreates(fixture), 1)
    },
  )

  test('a second runner refuses to start, and the first goes on', { timeout: 60_000 }, async () => {
    const { fixture, startRunner } = await processes()
    const first = await startRunner()

    await expect(startRunner()).rejects.toThrow('apply_runner_already_running')

    assert.isNull(first.exitCode)
    const dispatch = await startedDispatch(fixture)
    assert.strictEqual(await settled(fixture, dispatch), 'finished')
  })

  test(
    'a runner that loses its lock ends its apply at the next step, settles it, then fails',
    { timeout: 60_000 },
    async () => {
      const { fixture, startRunner } = await processes()
      const create = await unansweredCreate(fixture)
      const dispatch = await startedDispatch(fixture)
      const runner = await startRunner()
      const exited = once(runner, 'exit')
      await create.asked()

      await endLockConnection(fixture)
      await create.answer()

      assert.deepEqual(await exited, [1, null])
      assert.strictEqual(await state(fixture, dispatch), 'interrupted')
      assert.lengthOf(await stockCreates(fixture), 1)
      assert.isFalse(hostClaimed(fixture), 'its child ended first')
      assert.isEmpty(await barcodeLinks(fixture), 'nothing is sent after the create')
    },
  )

  test(
    'a database lost during apply ends the runner, and the next one settles what it couldn’t',
    { timeout: 60_000 },
    async () => {
      const { fixture, startRunner } = await processes()
      const create = await unansweredCreate(fixture)
      const dispatch = await startedDispatch(fixture)
      const exited = once(await startRunner(), 'exit')
      await create.asked()

      // For the runner and its child the database stays away until both have ended.
      const roles = [fixture.runner.name, fixture.apply.name]
      const logins = async (may: 'LOGIN' | 'NOLOGIN') => {
        for (const role of roles) {
          await fixture.db.pool.query(`ALTER ROLE ${role} ${may}`)
        }
      }
      await logins('NOLOGIN')
      await fixture.db.pool.query(
        'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = ANY($1)',
        [roles],
      )
      await create.answer()

      assert.deepEqual(await exited, [1, null])
      assert.isFalse(hostClaimed(fixture), 'its child ended first')
      assert.strictEqual(await state(fixture, dispatch), 'running')
      await logins('LOGIN')
      await startRunner()
      await settled(fixture, dispatch)
      assert.lengthOf(await stockCreates(fixture), 1)
      assert.isEmpty(await barcodeLinks(fixture), 'nothing is sent after the create')
    },
  )

  test('a runner told to stop lets its apply finish first', { timeout: 60_000 }, async () => {
    const { fixture, startRunner } = await processes()
    const create = await unansweredCreate(fixture)
    const dispatch = await startedDispatch(fixture)
    const runner = await startRunner()
    const exited = once(runner, 'exit')
    await create.asked()

    runner.kill('SIGTERM')
    await create.answer()

    assert.deepEqual(await exited, [0, null])
    assert.strictEqual(await state(fixture, dispatch), 'finished')
    assert.strictEqual((await readRun(fixture, dispatch.runId)).state, 'settled_complete')
  })

  test(
    'a dispatch waits for a host claim left behind, and a runner told to stop leaves it queued',
    { timeout: 60_000 },
    async () => {
      const { fixture, startRunner } = await processes()
      const left = await new ExternalGate(fixture.gateRoot).claim()
      const dispatch = await startedDispatch(fixture)
      const runner = await startRunner()
      const exited = once(runner, 'exit')
      await logged(fixture, 'writer_claim_held')
      runner.kill('SIGTERM')
      assert.deepEqual(await exited, [0, null])
      assert.strictEqual(await state(fixture, dispatch), 'queued')

      await left.releaseAfterReap()
      await startRunner()
      assert.strictEqual(await settled(fixture, dispatch), 'finished')
    },
  )
})
