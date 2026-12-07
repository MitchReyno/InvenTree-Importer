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
  const child = spawn(process.execPath, [
    '-e',
    "process.on('SIGTERM', () => {}); process.stdout.write('ready'); setInterval(() => {}, 1000)",
  ])
  const stop = stoppable(child, 200)
  await new Promise((resolve) => child.stdout.once('data', resolve))

  await stop()

  assert.equal(child.signalCode, 'SIGKILL')
})

test('a child that failed to spawn counts as stopped', async () => {
  const child = spawn('/nonexistent/owned-resources-test-binary')
  const stop = stoppable(child)
  await new Promise((resolve) => child.once('error', resolve))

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
