import { setImmediate as nextTurn } from 'node:timers/promises'
import { check, fc } from '@invimport/test-kit/sequence'
import { assert, describe, expect, test, vi } from 'vitest'
import { manualClock, useClock, withClock } from '#test/support/clocks.ts'
import { captureLogs, startLogCapture } from '#test/support/logs.ts'
import { runWorkerPasses } from './worker-passes.ts'

// The agent sessions spec's limits, stated here so changing the code's fails.
const LASTING_FAILURES = 5
const LASTING_FAILURE_MS = 60_000

const timeout = () => new Error('timeout exceeded when trying to connect')

describe('worker-passes', () => {
  test('a step that times out waits for the next pass and holds up no other', async (t) => {
    const time = manualClock()
    useClock(t, time.clock)
    const logs = captureLogs(t)
    const stop = new AbortController()
    const ran: string[] = []
    let failing = true
    const passes = runWorkerPasses(
      [
        {
          name: 'dispatch',
          run: async () => {
            ran.push('dispatch')
            if (failing) {
              throw timeout()
            }
          },
        },
        { name: 'wake', run: async () => ran.push('wake') },
      ],
      () => ran.push('after'),
      stop.signal,
    )
    await vi.waitFor(() => assert.lengthOf(time.pendingTimers(), 1))
    assert.deepEqual(ran.splice(0), ['dispatch', 'wake', 'after'])
    failing = false
    time.advance(500)
    await vi.waitFor(() => assert.lengthOf(time.pendingTimers(), 1))
    assert.deepEqual(ran, ['dispatch', 'wake', 'after'])
    assert.deepEqual(
      logs.records.map(({ event, step }) => [event, step]),
      [
        ['session_worker_step_retrying', 'dispatch'],
        ['session_worker_step_recovered', 'dispatch'],
      ],
    )
    stop.abort()
    await passes
  })

  test('losing the lock during a step ends the pass before the next, even as the step fails', async (t) => {
    useClock(t, manualClock().clock)
    captureLogs(t)
    const stop = new AbortController()
    await runWorkerPasses(
      [
        {
          name: 'dispatch',
          run: async () => {
            stop.abort()
            throw timeout()
          },
        },
        { name: 'wake', run: async () => assert.fail('no step starts once the lock is lost') },
      ],
      () => assert.fail('nothing starts beside a stopped pass'),
      stop.signal,
    )
  })

  test('losing the lock during the last step starts nothing beside the pass', async (t) => {
    useClock(t, manualClock().clock)
    const stop = new AbortController()
    await runWorkerPasses(
      [{ name: 'wake', run: async () => stop.abort() }],
      () => assert.fail('nothing starts beside a stopped pass'),
      stop.signal,
    )
  })

  test('a failure that isn’t brief stops the loop at once', async (t) => {
    useClock(t, manualClock().clock)
    const denied = Object.assign(new Error('permission denied'), { code: '42501' })
    const run = vi.fn(() => Promise.reject(denied))
    const passes = runWorkerPasses(
      [{ name: 'dispatch', run }],
      () => undefined,
      new AbortController().signal,
    )
    await expect(passes).rejects.toBe(denied)
    assert.lengthOf(run.mock.calls, 1)
  })

  const STEPS = ['trigger', 'dispatch', 'wake'] as const

  /** What one run of a step does, how long it takes, and whether the worker is stopped during it. */
  const EVENT = fc.record({
    outcome: fc.oneof(
      { weight: 6, arbitrary: fc.constant('ok' as const) },
      { weight: 12, arbitrary: fc.constant('brief' as const) },
      { weight: 1, arbitrary: fc.constant('fatal' as const) },
    ),
    ms: fc.constantFrom(0, 3_000, 8_000),
    stops: fc.oneof(
      { weight: 40, arbitrary: fc.constant(false) },
      { weight: 1, arbitrary: fc.constant(true) },
    ),
  })

  test('in any order of failures and stops, only a stop, a fatal failure or lasting ones end the loop', async () => {
    await check(
      'intake/brief-database-failures',
      'default',
      [fc.array(EVENT, { minLength: 1, maxLength: 60 })],
      async (events) => {
        const time = manualClock()
        const logs = startLogCapture()
        try {
          await withClock(time.clock, async () => {
            const stop = new AbortController()
            const left = [...events]
            const ran: string[] = []
            /** Each step's failures since it last went through, by when they came. */
            const failures = new Map<string, number[]>(STEPS.map((name) => [name, []]))
            let ending: 'stop' | 'reject' | undefined
            // Counted, not asserted: the loop would reject with a throw here, as it may have to.
            let lateSteps = 0
            const expectedLogs: string[] = []
            const steps = STEPS.map((name) => ({
              name,
              run: async () => {
                lateSteps += ending ? 1 : 0
                const event = left.shift() ?? { outcome: 'ok', ms: 0, stops: true }
                ran.push(name)
                time.advance(event.ms)
                if (event.stops) {
                  stop.abort()
                  ending = 'stop'
                }
                if (event.outcome === 'ok') {
                  if (failures.get(name)!.length > 0) {
                    expectedLogs.push(`${name} session_worker_step_recovered`)
                  }
                  failures.set(name, [])
                  return
                }
                const run = failures.get(name)!
                run.push(time.clock.now())
                const lasting =
                  run.length >= LASTING_FAILURES && run.at(-1)! - run[0]! >= LASTING_FAILURE_MS
                if (event.outcome === 'fatal' || lasting) {
                  ending = 'reject'
                } else if (run.length === 1) {
                  expectedLogs.push(`${name} session_worker_step_retrying`)
                }
                throw event.outcome === 'fatal' ? new Error('fatal') : timeout()
              },
            }))
            let ended: 'stop' | 'reject' | undefined
            let startedLate = false
            const besides = () => {
              if (ending) {
                startedLate = true
              }
            }
            void runWorkerPasses(steps, besides, stop.signal).then(
              () => (ended = 'stop'),
              () => (ended = 'reject'),
            )
            while (!ended) {
              await nextTurn()
              time.advance(500)
            }
            assert.strictEqual(lateSteps, 0, 'no step runs once the loop must end')
            assert.strictEqual(ended, ending)
            assert.isFalse(startedLate, 'nothing starts beside a pass once the loop must end')
            assert.deepEqual(
              ran,
              ran.map((_, index) => STEPS[index % STEPS.length]!),
              'every step runs in its turn',
            )
            const logged = logs.records.map(({ event, step }) => `${String(step)} ${String(event)}`)
            assert.deepEqual(
              logged,
              expectedLogs,
              'each run of failures is logged once at each end',
            )
          })
        } finally {
          logs.stop()
        }
      },
    )
  })
})
