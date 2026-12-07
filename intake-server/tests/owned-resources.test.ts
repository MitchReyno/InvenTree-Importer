import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ChildProcess, spawn } from 'node:child_process'
import { ownedResources, stoppable } from './support/owned-resources.ts'

test('owned resources are released in reverse order of acquisition', async () => {
  const hooks: (() => Promise<void>)[] = []
  const own = ownedResources({ after: (fn) => hooks.push(fn) })
  const released: string[] = []
  own(async () => {
    released.push('database')
  })
  own(async () => {
    released.push('worker')
  })

  await hooks[0]()

  assert.deepEqual(released, ['worker', 'database'])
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

  await assert.rejects(hooks[0](), /test_cleanup_stopped: 1 earlier resources kept/)
  assert.deepEqual(released, [])
})

test('a stop ends a running child and returns once it has exited', async () => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'])
  const stop = stoppable(child)

  await stop()

  assert.equal(child.signalCode, 'SIGTERM')
})

test('a stop escalates to SIGKILL when the child ignores SIGTERM', async () => {
  // A stand-in that ignores SIGTERM and exits on SIGKILL, so no timing on a real child matters.
  const child = new ChildProcess()
  Object.defineProperty(child, 'pid', { value: 4243 })
  const sent: string[] = []
  child.kill = (signal) => {
    sent.push(String(signal))
    if (signal === 'SIGKILL') {
      setImmediate(() => child.emit('exit', null, 'SIGKILL'))
    }
    return true
  }
  const stop = stoppable(child, 50)

  await stop()

  assert.deepEqual(sent, ['SIGTERM', 'SIGKILL'])
})

test('a child that failed to spawn counts as stopped', async () => {
  const child = spawn('/nonexistent/owned-resources-test-binary')
  // The helper's listener is the only one, so without it the spawn error would be uncaught.
  const stop = stoppable(child)
  await new Promise((resolve) => child.once('close', resolve))

  await stop()

  assert.equal(child.pid, undefined)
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

  await assert.rejects(stop(), /child_not_reaped:4242/)
  assert.deepEqual(sent, ['SIGTERM', 'SIGKILL'])
})
