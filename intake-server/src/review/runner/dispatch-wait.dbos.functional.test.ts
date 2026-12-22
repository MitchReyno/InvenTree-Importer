import { assert, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { DBOS, DBOSClient } from '@dbos-inc/dbos-sdk'
import { ownedResources, settlesWithin, stoppable, type Own } from '@invimport/test-kit/owned'
import type { TestHooks } from '@invimport/test-kit'
import { until } from '@invimport/test-kit/io'
import { isolatedDatabase } from '#test/support/database.ts'

/** How long a worker may take to exit once signalled; a drain is far shorter. */
const EXIT_MS = 15_000

interface WorkerTiming {
  delayMs?: number
  checkMs?: number
  applyMs?: number
}

/** An owned database with DBOS's tables, a closed gate, a scheduler and a claim directory path. */
async function gatedQueue(t: TestHooks) {
  const own = ownedResources(t)
  const db = await isolatedDatabase()
  own(() => db.dispose())
  const root = await mkdtemp(join(tmpdir(), 'dispatch-wait-'))
  own(() => rm(root, { recursive: true, force: true }))
  await DBOS.migrate(db.url)
  await db.pool.query('CREATE TABLE dispatch_wait_gate(open boolean NOT NULL)')
  await db.pool.query('INSERT INTO dispatch_wait_gate VALUES (false)')
  await db.pool.query(
    'CREATE TABLE dispatch_wait_attempt(n serial PRIMARY KEY, outcome text NOT NULL)',
  )
  const scheduler = await DBOSClient.create({
    systemDatabaseUrl: db.url,
    systemDatabasePoolSize: 2,
  })
  own(() => scheduler.destroy())
  const workflowId = `dispatch-wait:${randomUUID()}`
  const claimDir = join(root, 'writer')
  return {
    own,
    db,
    scheduler,
    workflowId,
    claimDir,
    open: () => db.pool.query('UPDATE dispatch_wait_gate SET open=true'),
    attempts: async () =>
      (
        await db.pool.query<{ outcome: string }>(
          'SELECT outcome FROM dispatch_wait_attempt ORDER BY n',
        )
      ).rows.map((row) => row.outcome),
    steps: async () => (await scheduler.listWorkflowSteps(workflowId)) ?? [],
    status: async () => (await scheduler.getWorkflow(workflowId))?.status,
    enqueue: () =>
      scheduler.enqueue({
        workflowID: workflowId,
        workflowName: 'dispatchWait',
        queueName: 'dispatch-wait',
        appVersion: 'dispatch-wait-v1',
      }),
    worker: (timing: WorkerTiming = {}) => worker(own, db.url, claimDir, timing),
  }
}

async function worker(
  own: Own,
  url: string,
  claimDir: string,
  { delayMs = 1500, checkMs = 0, applyMs = 0 }: WorkerTiming,
): Promise<ChildProcess> {
  const child = spawn(
    process.execPath,
    [
      '--import',
      'tsx',
      fileURLToPath(
        new URL('../../../tests/support/workers/dispatch-wait-worker.ts', import.meta.url),
      ),
    ],
    {
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        INTAKE_QUALIFICATION_DATABASE_URL: url,
        DISPATCH_WAIT_CLAIM_DIR: claimDir,
        DISPATCH_WAIT_DELAY_MS: String(delayMs),
        DISPATCH_WAIT_CHECK_MS: String(checkMs),
        DISPATCH_WAIT_APPLY_MS: String(applyMs),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
  own(stoppable(child))
  let output = ''
  child.stdout!.on('data', (value) => {
    output += String(value)
  })
  child.stderr!.resume()
  await until(
    'worker READY output',
    async () => output,
    (value) => value.includes('READY'),
  )
  return child
}

/** Sends SIGTERM and returns the exit, failing if the worker outlives `EXIT_MS`. */
async function terminate(child: ChildProcess) {
  const exited = once(child, 'exit')
  child.kill('SIGTERM')
  assert.ok(await settlesWithin(exited, EXIT_MS), 'the worker outlived its drain')
  return exited
}

const decided = (outcomes: string[]) => outcomes.filter((outcome) => outcome === 'decided')
const ended = (outcomes: string[]) => outcomes.filter((outcome) => outcome !== 'checking')

describe('dispatch-wait dbos', () => {
  test(
    'a runner stopped while a dispatch waits exits after its drain and leaves the wait to resume',
    { timeout: 60000 },
    async (t) => {
      const queue = await gatedQueue(t)
      // A pause far longer than the test, as the one-minute backoff is longer than a drain.
      const child = await queue.worker({ delayMs: 600_000 })
      await queue.enqueue()
      await until('first wait recorded', queue.steps, (value) => value.length >= 2)
      assert.deepEqual(await terminate(child), [0, null])
      assert.strictEqual(await queue.status(), 'PENDING')
    },
  )

  test(
    'a waiting dispatch survives a crash mid-wait, resumes without repeating a recorded attempt and decides once',
    { timeout: 90000 },
    async (t) => {
      const queue = await gatedQueue(t)
      const first = await queue.worker()
      await queue.enqueue()
      // The first attempt is recorded and its pause has begun.
      await until('first wait recorded', queue.steps, (value) => value.length >= 2)
      const killed = once(first, 'exit')
      first.kill('SIGKILL')
      assert.ok(await settlesWithin(killed, EXIT_MS))
      assert.deepEqual(ended(await queue.attempts()), ['waiting'])
      assert.strictEqual(await queue.status(), 'PENDING')

      await queue.worker()
      await until('a resumed attempt', queue.attempts, (value) => ended(value).length >= 2)
      await queue.open()
      await until('the dispatch decided', queue.status, (value) => value === 'SUCCESS', {
        timeoutMs: 30_000,
      })
      assert.strictEqual(
        await queue.scheduler.retrieveWorkflow<string>(queue.workflowId).getResult(),
        'started',
      )
      const made = ended(await queue.attempts())
      assert.deepEqual(made.slice(-2), ['claimed', 'decided'])
      assert.ok(made.slice(0, -2).every((outcome) => outcome === 'waiting'))
      // Every attempt ran exactly once: the recorded first one was replayed, not repeated.
      const recorded = (await queue.steps()).filter((step) => step.name === 'manualDispatchAttempt')
      assert.strictEqual(recorded.length, made.length - 1)
    },
  )

  test(
    'a writer that returns while the runner stops is not claimed; the next runner decides once',
    { timeout: 90000 },
    async (t) => {
      const queue = await gatedQueue(t)
      const stopping = await queue.worker({ delayMs: 100, checkMs: 3000 })
      await queue.enqueue()
      // An attempt has begun its check: the writer returns, then the runner is told to stop.
      await until('a check in flight', queue.attempts, (value) => value.at(-1) === 'checking')
      await queue.open()
      assert.deepEqual(await terminate(stopping), [0, null])
      assert.deepEqual(ended(await queue.attempts()), ['stopping'])
      assert.strictEqual(existsSync(queue.claimDir), false)
      assert.strictEqual(await queue.status(), 'PENDING')

      await queue.worker()
      await until('the dispatch decided', queue.status, (value) => value === 'SUCCESS', {
        timeoutMs: 30_000,
      })
      const made = ended(await queue.attempts())
      assert.deepEqual(made, ['stopping', 'claimed', 'decided'])
      assert.strictEqual(decided(made).length, 1)
    },
  )

  test(
    'a runner stopped while a claimed attempt applies exits only after it ends and its claim is released',
    { timeout: 60000 },
    async (t) => {
      const queue = await gatedQueue(t)
      await queue.open()
      const child = await queue.worker({ applyMs: 3000 })
      await queue.enqueue()
      await until('the attempt claimed', queue.attempts, (value) => value.includes('claimed'))
      // DBOS's own drain gives up after 100 ms; the runner still waits for the attempt.
      assert.deepEqual(await terminate(child), [0, null])
      assert.strictEqual(existsSync(queue.claimDir), false, 'the claim outlived the runner')
      assert.deepEqual(ended(await queue.attempts()), ['claimed', 'decided'])
    },
  )
})
