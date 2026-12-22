import '#/time/install.ts'
import { DBOS } from '@dbos-inc/dbos-sdk'
import pg from 'pg'
import { dispatchWaits, durableDispatch, exitOnceStopped } from '#/review/runner/dispatch-wait.ts'

// The runner's wait loop alone: each attempt reads a gate the test opens and records itself.
const url = process.env.INTAKE_QUALIFICATION_DATABASE_URL
if (!url || !/^intake_test_[a-f0-9]+$/.test(new URL(url).pathname.slice(1)))
  throw new Error('owned_qualification_database_required')
const pool = new pg.Pool({ connectionString: url, max: 2 })
const delayMs = Number(process.env.DISPATCH_WAIT_DELAY_MS ?? 1500)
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
DBOS.registerWorkflow(
  async () => {
    const workflowId = DBOS.workflowID!
    return durableDispatch(
      DBOS,
      workflowId,
      waits,
      async () => {
        const gate = await pool.query<{ open: boolean }>('SELECT open FROM dispatch_wait_gate')
        const open = gate.rows[0].open
        await pool.query('INSERT INTO dispatch_wait_attempt(outcome) VALUES ($1)', [
          open ? 'decided' : 'waiting',
        ])
        return open
          ? { kind: 'decided' as const, result: 'started' }
          : { kind: 'waiting' as const, reason: 'writer_identity_changed' as const }
      },
      () => delayMs,
    )
  },
  { name: 'dispatchWait' },
)
// Stops as the runner does: DBOS's drain, then the pool, then `exitOnceStopped`.
await exitOnceStopped(async () => {
  const stopped = new Promise((resolve) => process.once('SIGTERM', resolve))
  await DBOS.launch()
  await DBOS.registerQueue('dispatch-wait', { workerConcurrency: 1 })
  process.stdout.write('READY\n')
  await stopped
  await DBOS.shutdown({ workflowCompletionTimeoutMS: 100 })
  await pool.end()
})
