import { assert } from '@invimport/test-kit/assert'
import { expect, test, describe } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { ChildProcess, spawn } from 'node:child_process'
import { ownedResources, stoppable } from '@invimport/test-kit/owned'

describe('owned-resources', () => {
  /** Resolves after pending callbacks and promise jobs have had a turn. */
  const settle = () => new Promise((resolve) => setImmediate(resolve))

  /** Whether a promise is still pending after one turn. */
  const pending = async (promise: Promise<unknown>) =>
    (await Promise.race([promise.then(() => false), settle().then(() => true)])) as boolean

  test('owned resources are released in reverse order, each after the last finishes', async () => {
    const hooks: (() => Promise<void>)[] = []
    const own = ownedResources({ after: (fn) => hooks.push(fn) })
    const released: string[] = []
    let finishWorker = () => {}
    const workerStopped = new Promise<void>((resolve) => {
      finishWorker = resolve
    })
    own(async () => {
      released.push('database')
    })
    own(async () => {
      released.push('worker stopping')
      await workerStopped
      released.push('worker stopped')
    })

    const cleanup = hooks[0]()
    await settle()
    assert.deepEqual(released, ['worker stopping'])
    finishWorker()
    await cleanup

    assert.deepEqual(released, ['worker stopping', 'worker stopped', 'database'])
  })

  test('a release that fails keeps everything acquired before it', async () => {
    const hooks: (() => Promise<void>)[] = []
    const own = ownedResources({ after: (fn) => hooks.push(fn) })
    const released: string[] = []
    own(async () => {
      released.push('database')
    })
    own(async () => {
      throw new Error('worker_still_running')
    })

    await expect(hooks[0]()).rejects.toThrow(/test_cleanup_stopped: 1 earlier resources kept/)
    assert.deepEqual(released, [])
  })

  test('independent releases all run past a failure, which is still reported', async () => {
    const hooks: (() => Promise<void>)[] = []
    const own = ownedResources({ after: (fn) => hooks.push(fn) }, { continuePastFailure: true })
    const released: string[] = []
    own(async () => {
      released.push('directory')
    })
    own(async () => {
      throw new Error('socket_close_failed')
    })
    own(async () => {
      released.push('bridge')
    })

    await expect(hooks[0]()).rejects.toSatisfy(
      (value) =>
        ((error: AggregateError) => {
          assert.match(error.message, /test_cleanup_failed: 1 releases failed/)
          assert.match(String(error.errors[0]), /socket_close_failed/)
          return true
        })(value) === true,
    )
    assert.deepEqual(released, ['bridge', 'directory'])
  })

  test('a stop ends a running child and returns once it has exited', async (t) => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'])
    // Independent of the stop under test, so a regression cannot leave the child running.
    testCleanup(t).after(() => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL')
      }
    })
    const stop = stoppable(child)

    await stop()

    assert.strictEqual(child.signalCode, 'SIGTERM')
  })

  test('a stop escalates to SIGKILL and waits for the exit that follows', async () => {
    // A stand-in that ignores SIGTERM and exits on SIGKILL only when the test lets it.
    const child = new ChildProcess()
    Object.defineProperty(child, 'pid', { value: 4243 })
    const sent: string[] = []
    let killed = () => {}
    const killSent = new Promise<void>((resolve) => {
      killed = resolve
    })
    child.kill = (signal) => {
      sent.push(String(signal))
      if (signal === 'SIGKILL') {
        killed()
      }
      return true
    }
    const stop = stoppable(child, 1000)

    const stopping = stop()
    await killSent
    assert.deepEqual(sent, ['SIGTERM', 'SIGKILL'])
    assert.strictEqual(await pending(stopping), true, 'the stop waits for the exit')
    child.emit('exit', null, 'SIGKILL')

    await stopping
  })

  test('a child that failed to spawn counts as stopped', async () => {
    const child = spawn('/nonexistent/owned-resources-test-binary')
    // The helper's listener is the only one, so without it the spawn error would be uncaught.
    const stop = stoppable(child)
    await new Promise((resolve) => child.once('close', resolve))

    await stop()

    assert.strictEqual(child.pid, undefined)
  })

  test('a signal that fails to send is not taken as the child exiting', async () => {
    // A stand-in whose signals fail as a refused kill does: `error` is emitted and nothing exits.
    const child = new ChildProcess()
    Object.defineProperty(child, 'pid', { value: 4242 })
    const sent: string[] = []
    child.kill = (signal) => {
      sent.push(String(signal))
      child.emit('error', Object.assign(new Error('kill EPERM'), { code: 'EPERM' }))
      return false
    }
    const stop = stoppable(child, 20)

    await expect(stop()).rejects.toThrow(/child_not_reaped:4242/)
    assert.deepEqual(sent, ['SIGTERM', 'SIGKILL'])
  })
})
