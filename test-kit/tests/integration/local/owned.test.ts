import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { assert } from '@invimport/test-kit/assert'
import { expect, test, type TestContext } from 'vitest'

import { killedGroup } from '../../../src/owned.ts'

/** A detached child that runs until killed, with a teardown of its own in case the helper fails. */
function sleeper(t: TestContext) {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    detached: true,
    stdio: 'ignore',
  })
  // TODO(#732): this rejects on a failed spawn too, so teardown reports that error a second time.
  const exited = once(child, 'exit')
  t.onTestFinished(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL')
      await exited
    }
  })
  return child
}

test('a released process group is killed and its leader has exited', async (t) => {
  const child = sleeper(t)
  const release = killedGroup(child)
  await once(child, 'spawn')
  await release()
  assert.strictEqual(child.signalCode, 'SIGKILL')
})

test('a group that already exited releases at once', async () => {
  const child = spawn(process.execPath, ['-e', ''], { detached: true, stdio: 'ignore' })
  const release = killedGroup(child)
  await once(child, 'exit')
  await release()
})

test('a group whose leader does not exit in time fails its release', async (t) => {
  const child = sleeper(t)
  const release = killedGroup(child, 50)
  await once(child, 'spawn')
  // Hides the exit from the helper, registered last; the fallback's own observer still sees it.
  child.removeListener('exit', child.listeners('exit').at(-1) as () => void)
  await expect(release()).rejects.toMatchObject({ message: `group_not_reaped:${child.pid}` })
})
