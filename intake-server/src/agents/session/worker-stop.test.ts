import { assert, describe, expect, test } from 'vitest'
import { runStartedWorker, SessionWorkerFailed, sessionStopCode } from './worker-stop.ts'

const denied = Object.assign(new Error('permission denied'), { code: '42501' })

/** What a worker that fails so stops with. */
const stopped = (error: unknown, hasStarted: boolean) =>
  runStartedWorker(async (started) => {
    if (hasStarted) {
      started()
    }
    throw error
  }).then(
    () => assert.fail('the worker stopped cleanly'),
    (failure: unknown) => failure,
  )

describe('worker-stop', () => {
  test('a failure is a refused start only before the worker has started', async () => {
    const failure = new Error('timeout exceeded when trying to connect')
    assert.strictEqual(
      sessionStopCode(await stopped(failure, false)),
      'session_agent_startup_refused',
    )
    const later = await stopped(failure, true)
    assert.strictEqual(sessionStopCode(later), 'session_agent_failed')
    assert.strictEqual((later as SessionWorkerFailed).cause, failure)
  })

  test('a failure with a code of its own keeps it, started or not', async () => {
    for (const hasStarted of [false, true]) {
      const lost = new Error('agent_supervisor_lock_lost')
      assert.strictEqual(await stopped(lost, hasStarted), lost)
      assert.strictEqual(sessionStopCode(lost), 'agent_supervisor_lock_lost')
      assert.strictEqual(
        sessionStopCode(await stopped(denied, hasStarted)),
        'agent_database_permission_denied',
      )
    }
  })

  test('a worker that ends by itself has not failed', async () => {
    await expect(runStartedWorker(async (started) => started())).resolves.toBeUndefined()
  })
})
