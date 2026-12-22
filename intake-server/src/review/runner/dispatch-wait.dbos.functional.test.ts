import { assert, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { DBOS, DBOSClient } from '@dbos-inc/dbos-sdk'
import { settlesWithin } from '@invimport/test-kit/owned'
import { until } from '@invimport/test-kit/io'
import { isolatedDatabase } from '#test/support/database.ts'

describe('dispatch-wait dbos', () => {
  async function stop(child: ChildProcess, signal: NodeJS.Signals) {
    if (child.exitCode !== null || child.signalCode !== null) {
      return
    }
    const exited = once(child, 'exit')
    child.kill(signal)
    await exited
  }

  async function worker(url: string, delayMs = 1500): Promise<ChildProcess> {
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
          DISPATCH_WAIT_DELAY_MS: String(delayMs),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    let output = ''
    child.stdout!.on('data', (value) => {
      output += String(value)
    })
    child.stderr!.resume()
    try {
      await until(
        'worker READY output',
        async () => output,
        (value) => value.includes('READY'),
      )
      return child
    } catch (error) {
      await stop(child, 'SIGKILL')
      throw error
    }
  }

  async function gatedQueue(db: Awaited<ReturnType<typeof isolatedDatabase>>) {
    await DBOS.migrate(db.url)
    await db.pool.query('CREATE TABLE dispatch_wait_gate(open boolean NOT NULL)')
    await db.pool.query('INSERT INTO dispatch_wait_gate VALUES (false)')
    await db.pool.query(
      'CREATE TABLE dispatch_wait_attempt(n serial PRIMARY KEY, outcome text NOT NULL)',
    )
  }

  test(
    'a runner stopped while a dispatch waits exits after its drain and leaves the wait to resume',
    { timeout: 60000 },
    async () => {
      const db = await isolatedDatabase()
      let client: DBOSClient | undefined
      let child: ChildProcess | undefined
      try {
        await gatedQueue(db)
        client = await DBOSClient.create({ systemDatabaseUrl: db.url, systemDatabasePoolSize: 2 })
        const scheduler = client
        const workflowId = `dispatch-wait:${randomUUID()}`
        // A pause far longer than the test, as the one-minute backoff is longer than a drain.
        child = await worker(db.url, 600_000)
        await scheduler.enqueue({
          workflowID: workflowId,
          workflowName: 'dispatchWait',
          queueName: 'dispatch-wait',
          appVersion: 'dispatch-wait-v1',
        })
        await until(
          'first wait recorded',
          async () => (await scheduler.listWorkflowSteps(workflowId)) ?? [],
          (value) => value.length >= 2,
        )
        const exited = once(child, 'exit')
        child.kill('SIGTERM')
        assert.ok(await settlesWithin(exited, 10000), 'the worker outlived its drain')
        assert.deepEqual(await exited, [0, null])
        assert.strictEqual((await scheduler.getWorkflow(workflowId))?.status, 'PENDING')
      } finally {
        if (child) {
          await stop(child, 'SIGKILL')
        }
        await client?.destroy()
        await db.dispose()
      }
    },
  )

  test(
    'a waiting dispatch survives a crash mid-wait, resumes without repeating a recorded attempt and decides once',
    { timeout: 90000 },
    async () => {
      const db = await isolatedDatabase()
      let client: DBOSClient | undefined
      let child: ChildProcess | undefined
      try {
        await gatedQueue(db)
        client = await DBOSClient.create({ systemDatabaseUrl: db.url, systemDatabasePoolSize: 2 })
        const scheduler = client
        const workflowId = `dispatch-wait:${randomUUID()}`
        const attempts = async () =>
          (
            await db.pool.query<{ outcome: string }>(
              'SELECT outcome FROM dispatch_wait_attempt ORDER BY n',
            )
          ).rows.map((row) => row.outcome)
        const steps = async () => (await scheduler.listWorkflowSteps(workflowId)) ?? []

        child = await worker(db.url)
        await scheduler.enqueue({
          workflowID: workflowId,
          workflowName: 'dispatchWait',
          queueName: 'dispatch-wait',
          appVersion: 'dispatch-wait-v1',
        })
        // The first attempt is recorded and its pause has begun.
        await until('first wait recorded', steps, (value) => value.length >= 2)
        await stop(child, 'SIGKILL')
        assert.deepEqual(await attempts(), ['waiting'])
        assert.strictEqual((await scheduler.getWorkflow(workflowId))?.status, 'PENDING')

        child = await worker(db.url)
        await until('a resumed attempt', attempts, (value) => value.length >= 2)
        await db.pool.query('UPDATE dispatch_wait_gate SET open=true')
        assert.strictEqual(
          await scheduler.retrieveWorkflow<string>(workflowId).getResult(),
          'started',
        )

        const made = await attempts()
        assert.strictEqual(made.filter((outcome) => outcome === 'decided').length, 1)
        assert.strictEqual(made.at(-1), 'decided')
        assert.ok(made.slice(0, -1).every((outcome) => outcome === 'waiting'))
        // Every attempt ran exactly once: the recorded first one was replayed, not repeated.
        const recorded = (await steps()).filter((step) => step.name === 'manualDispatchAttempt')
        assert.strictEqual(recorded.length, made.length)
        assert.strictEqual((await scheduler.getWorkflow(workflowId))?.status, 'SUCCESS')
      } finally {
        if (child) {
          await stop(child, 'SIGTERM')
        }
        await client?.destroy()
        await db.dispose()
      }
    },
  )
})
