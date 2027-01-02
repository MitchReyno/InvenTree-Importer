import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { runnerLifecycle } from './runner-lifecycle.ts'

useSystemClock()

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

  test('a pause ends early once the runner is told to stop', async () => {
    const lifecycle = runnerLifecycle()
    const pause = lifecycle.pause(3_600_000)
    lifecycle.stop()
    await pause
    await lifecycle.pause(3_600_000)
  })

  test('a stop lets the apply under way finish, and a failure tells it to end', async () => {
    const stopped = runnerLifecycle()
    stopped.stop()
    assert.strictEqual(stopped.halt.aborted, false)

    const failed = runnerLifecycle()
    const order: string[] = []
    void failed.track(async () => {
      await new Promise((resolve) => failed.halt.addEventListener('abort', resolve))
      order.push('apply ended')
    })
    const first = new Error('apply_runner_lock_lost')
    failed.fail(first)
    failed.fail(new Error('a later one'))

    assert.strictEqual(failed.stopping(), true)
    await expect(failed.settled()).rejects.toBe(first)
    assert.deepEqual(order, ['apply ended'], 'the runner ends after its apply')
  })
})
