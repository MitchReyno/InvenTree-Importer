import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import test from 'node:test'

import { killedGroup } from '../../../src/owned.ts'

function sleeper() {
  return spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    detached: true,
    stdio: 'ignore',
  })
}

test('a released process group is killed and its leader has exited', async () => {
  const child = sleeper()
  const release = killedGroup(child)
  await once(child, 'spawn')
  await release()
  assert.equal(child.signalCode, 'SIGKILL')
})

test('a group that already exited releases at once', async () => {
  const child = spawn(process.execPath, ['-e', ''], { detached: true, stdio: 'ignore' })
  const release = killedGroup(child)
  await once(child, 'exit')
  await release()
})

test('a group whose leader does not exit in time fails its release', async () => {
  const child = sleeper()
  const release = killedGroup(child, 50)
  await once(child, 'spawn')
  // The kill lands, but the exit is not observed until after the deadline is checked.
  child.removeAllListeners('exit')
  await assert.rejects(release(), { message: `group_not_reaped:${child.pid}` })
})
