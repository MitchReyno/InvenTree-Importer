import { afterEach, assert, beforeEach, describe, test, vi } from 'vitest'
import { manualClock, useClock } from '#test/support/clocks.ts'
import { startLogCapture } from '#test/support/logs.ts'
import { runEntrypoint, STOP_EXIT_GRACE_MS } from './entrypoint.ts'
import { configureLog, log } from './log.ts'

describe('entrypoint', () => {
  let capture: ReturnType<typeof startLogCapture>

  beforeEach(() => {
    capture = startLogCapture()
    vi.stubEnv('INTAKE_LOG_LEVEL', undefined)
  })

  afterEach(() => {
    capture.stop()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    process.exitCode = undefined
  })

  /** Resolves once the entry point has recorded that it stopped. */
  function stopped(run: (onStop: (error: unknown) => void) => void) {
    return new Promise<unknown>((resolve) => run(resolve))
  }

  test('a main that succeeds sets the role and stops nothing', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    await new Promise<void>((resolve) => {
      runEntrypoint('sample-role', async () => {
        log.info({ event: 'started' })
        resolve()
      })
    })

    assert.deepEqual(
      capture.records.map((record) => [record.event, record.role]),
      [['started', 'sample-role']],
    )
    assert.isUndefined(process.exitCode)
    assert.deepEqual(manual.pendingTimers(), [])
  })

  test('a failure is recorded, then reported, and the process is made to exit after the grace', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
    const failure = new Error('main failed')
    let recordedFirst = false
    const reported = await stopped((resolve) =>
      runEntrypoint(
        'sample-role',
        async () => {
          throw failure
        },
        (error) => {
          recordedFirst = capture.records.length === 1
          resolve(error)
        },
      ),
    )

    assert.strictEqual(reported, failure)
    assert.isTrue(recordedFirst)
    assert.strictEqual(capture.records[0]!.event, 'process_stopped')
    assert.strictEqual(process.exitCode, 1)
    // Unreferenced, so a process with nothing else open ends without waiting for it.
    assert.deepEqual(manual.pendingTimers(), [{ at: STOP_EXIT_GRACE_MS, unref: true }])
    manual.advance(STOP_EXIT_GRACE_MS - 1)
    assert.lengthOf(exit.mock.calls, 0)
    manual.advance(1)
    assert.deepEqual(exit.mock.calls, [[1]])
  })

  test('a supervisor names its own stop event and code', async (t) => {
    useClock(t, manualClock().clock)
    await stopped((resolve) =>
      runEntrypoint('agent', () => Promise.reject(new Error('lost')), resolve, {
        event: 'session_agent_stopped',
        code: (error) => `code:${(error as Error).message}`,
      }),
    )

    assert.strictEqual(capture.records[0]!.event, 'session_agent_stopped')
    assert.strictEqual(capture.records[0]!.code, 'code:lost')
  })

  test('an invalid log level stops the process before main runs, and is still recorded', async (t) => {
    useClock(t, manualClock().clock)
    vi.stubEnv('INTAKE_LOG_LEVEL', 'loud')
    let ran = false
    await stopped((resolve) =>
      runEntrypoint(
        'sample-role',
        async () => {
          ran = true
        },
        resolve,
      ),
    )
    configureLog({ role: 'test', level: 'debug' })

    assert.isFalse(ran)
    assert.strictEqual(process.exitCode, 1)
    assert.strictEqual(capture.records[0]!.role, 'sample-role')
    assert.strictEqual((capture.records[0]!.error as { code: string }).code, 'invalid_log_level')
  })
})
