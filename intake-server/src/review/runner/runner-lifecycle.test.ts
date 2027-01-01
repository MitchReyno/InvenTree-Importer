import { assert, test, describe } from 'vitest'
import { drainRunner, runnerLifecycle } from './runner-lifecycle.ts'

describe('runner-lifecycle', () => {
  test('a runner is not stopping until told to stop', () => {
    const lifecycle = runnerLifecycle()
    assert.strictEqual(lifecycle.stopping(), false)
    lifecycle.stop()
    assert.strictEqual(lifecycle.stopping(), true)
  })

  test('settled waits for every attempt in flight, including one started while waiting', async () => {
    const lifecycle = runnerLifecycle()
    const ended: string[] = []
    let finishFirst = () => {}
    let finishSecond = () => {}
    const first = lifecycle.track(
      () =>
        new Promise<void>((resolve) => {
          finishFirst = () => {
            ended.push('first')
            resolve()
          }
        }),
    )
    let settled = false
    const waiting = lifecycle.settled().then(() => {
      settled = true
    })
    const second = lifecycle.track(
      () =>
        new Promise<void>((resolve) => {
          finishSecond = () => {
            ended.push('second')
            resolve()
          }
        }),
    )
    finishFirst()
    await first
    await Promise.resolve()
    assert.strictEqual(settled, false, 'an attempt is still running')
    finishSecond()
    await second
    await waiting
    assert.deepEqual(ended, ['first', 'second'])
  })

  test('a failed attempt still ends its count, and its failure reaches its caller', async () => {
    const lifecycle = runnerLifecycle()
    const failure = new Error('apply_interrupted_inspect_original_run')
    let caught: unknown
    try {
      await lifecycle.track(() => Promise.reject(failure))
    } catch (error) {
      caught = error
    }
    assert.strictEqual(caught, failure)
    await lifecycle.settled()
  })

  test('control: with nothing in flight, settled resolves at once', async () => {
    await runnerLifecycle().settled()
  })

  test('a drain stops new claims, then waits for DBOS and for the attempt DBOS gave up on', async () => {
    const lifecycle = runnerLifecycle()
    const steps: string[] = []
    let finish = () => {}
    const attempt = lifecycle.track(
      () =>
        new Promise<void>((resolve) => {
          finish = () => {
            steps.push('attempt ended')
            resolve()
          }
        }),
    )
    const drained = drainRunner(
      {
        async shutdown(options) {
          steps.push(
            `stopping=${lifecycle.stopping()} shutdown ${options.workflowCompletionTimeoutMS}`,
          )
        },
      },
      lifecycle,
      100,
    ).then(() => steps.push('drained'))
    await Promise.resolve()
    await Promise.resolve()
    assert.deepEqual(steps, ['stopping=true shutdown 100'])
    finish()
    await attempt
    await drained
    assert.deepEqual(steps, ['stopping=true shutdown 100', 'attempt ended', 'drained'])
  })
})
