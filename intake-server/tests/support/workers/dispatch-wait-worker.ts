import '#/time/install.ts'
import { mkdir, rmdir } from 'node:fs/promises'
import { DBOS } from '@dbos-inc/dbos-sdk'
import pg from 'pg'
import { sleep } from '#/time/clock.ts'
import { dispatchWaits, durableDispatch, exitOnceStopped } from '#/review/runner/dispatch-wait.ts'
import { drainRunner, runnerLifecycle } from '#/review/runner/runner-lifecycle.ts'

// The runner's wait loop and stop alone. Each attempt records itself, takes `CHECK_MS` to check a
// gate the test opens, and once open claims as the runner does: unless stopping, it holds a claim
// directory for `APPLY_MS`, as an apply child holds the host claim.
const url = process.env.INTAKE_QUALIFICATION_DATABASE_URL
if (!url || !/^intake_test_[a-f0-9]+$/.test(new URL(url).pathname.slice(1)))
  throw new Error('owned_qualification_database_required')
const claimDir = process.env.DISPATCH_WAIT_CLAIM_DIR
if (!claimDir) throw new Error('claim_dir_required')
const pool = new pg.Pool({ connectionString: url, max: 2 })
const delayMs = Number(process.env.DISPATCH_WAIT_DELAY_MS ?? 1500)
const checkMs = Number(process.env.DISPATCH_WAIT_CHECK_MS ?? 0)
const applyMs = Number(process.env.DISPATCH_WAIT_APPLY_MS ?? 0)
const record = (outcome: string) =>
  pool.query('INSERT INTO dispatch_wait_attempt(outcome) VALUES ($1)', [outcome])

DBOS.setConfig({
  name: 'intake-dispatch-wait',
  systemDatabaseUrl: url,
  applicationVersion: 'dispatch-wait-v1',
  executorID: 'dispatch-wait-owner',
  runAdminServer: false,
  systemDatabasePoolSize: 3,
  logLevel: 'ERROR',
})
const waits = dispatchWaits()
const lifecycle = runnerLifecycle()
DBOS.registerWorkflow(
  async () => {
    const workflowId = DBOS.workflowID!
    return durableDispatch(
      DBOS,
      workflowId,
      waits,
      () =>
        lifecycle.track(async () => {
          await record('checking')
          await sleep(checkMs)
          const gate = await pool.query<{ open: boolean }>('SELECT open FROM dispatch_wait_gate')
          if (!gate.rows[0].open) {
            await record('waiting')
            return { kind: 'waiting' as const, reason: 'writer_identity_changed' as const }
          }
          if (lifecycle.stopping()) {
            await record('stopping')
            return { kind: 'waiting' as const, reason: 'runner_stopping' as const }
          }
          await record('claimed')
          await mkdir(claimDir)
          await sleep(applyMs)
          await rmdir(claimDir)
          await record('decided')
          return { kind: 'decided' as const, result: 'started' }
        }),
      () => delayMs,
    )
  },
  { name: 'dispatchWait' },
)
// Stops as the runner does: `drainRunner`, then the pool, then `exitOnceStopped`.
await exitOnceStopped(async () => {
  const stopped = new Promise((resolve) => process.once('SIGTERM', resolve))
  await DBOS.launch()
  await DBOS.registerQueue('dispatch-wait', { workerConcurrency: 1 })
  process.stdout.write('READY\n')
  await stopped
  await drainRunner(DBOS, lifecycle, 100)
  await pool.end()
})
