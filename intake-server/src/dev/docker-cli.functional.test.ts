import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import {
  dockerDaemonDown,
  dockerNotRunning,
  isDockerNotRunning,
  requireDockerDaemon,
  runner,
} from '#/dev/docker-cli.ts'

describe('docker-cli', () => {
  const STOPPED =
    'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?'

  const NEWER_CLIENT =
    'failed to connect to the docker API at unix:///Users/dev/.docker/run/docker.sock; check if the path is correct and if the daemon is running: dial unix /Users/dev/.docker/run/docker.sock: connect: no such file or directory'

  const DENIED =
    'permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock'

  async function fakeDocker(script: string) {
    const directory = await mkdtemp(join(tmpdir(), 'docker-cli-'))
    const path = join(directory, 'docker')
    await writeFile(path, script, { mode: 0o755 })
    return path
  }

  test('a stopped engine is recognised from Docker diagnostics', () => {
    assert.strictEqual(dockerDaemonDown(STOPPED), true)
    assert.strictEqual(dockerDaemonDown(NEWER_CLIENT), true)
    assert.strictEqual(
      dockerDaemonDown(
        'error during connect: this error may indicate that the docker daemon is not running',
      ),
      true,
    )
    assert.strictEqual(dockerDaemonDown(DENIED), false)
    assert.strictEqual(dockerDaemonDown('Error response from daemon: conflict'), false)
    assert.strictEqual(dockerDaemonDown(''), false)
  })

  test('requireDockerDaemon refuses only a stopped engine', async () => {
    const stopped = await fakeDocker(`#!/bin/sh
echo ${JSON.stringify(STOPPED)} >&2
exit 1
`)
    {
      let thrown: unknown = undefined
      let didThrow = false
      try {
        ;(() => requireDockerDaemon(stopped, {}))()
      } catch (error) {
        didThrow = true
        thrown = error
      }
      assert.strictEqual(didThrow, true)
      assert.strictEqual(
        ((error) => isDockerNotRunning(error) && error.explained === false)(thrown),
        true,
      )
    }

    const denied = await fakeDocker(`#!/bin/sh
echo ${JSON.stringify(DENIED)} >&2
exit 1
`)
    assert.doesNotThrow(() => requireDockerDaemon(denied, {}))

    const ready = await fakeDocker(`#!/bin/sh
echo 27.0.3
exit 0
`)
    assert.doesNotThrow(() => requireDockerDaemon(ready, {}))
  })

  test('runner turns a stopped engine into the same refusal and keeps other failures', async () => {
    const stopped = await fakeDocker(`#!/bin/sh
echo ${JSON.stringify(STOPPED)} >&2
exit 1
`)
    {
      let thrown: unknown = undefined
      let didThrow = false
      try {
        ;(() => runner(stopped, {})('ps'))()
      } catch (error) {
        didThrow = true
        thrown = error
      }
      assert.strictEqual(didThrow, true)
      assert.strictEqual(isDockerNotRunning(thrown), true)
    }

    const missing = await fakeDocker(`#!/bin/sh
echo 'Error: No such container: absent' >&2
exit 1
`)
    {
      let thrown: unknown = undefined
      let didThrow = false
      try {
        ;(() => runner(missing, {})('inspect', 'absent'))()
      } catch (error) {
        didThrow = true
        thrown = error
      }
      assert.strictEqual(didThrow, true)
      assert.strictEqual(((error) => !isDockerNotRunning(error))(thrown), true)
    }
  })

  test('an explained refusal is the same code with the sentence already printed', () => {
    const error = dockerNotRunning(true)
    assert.strictEqual(isDockerNotRunning(error), true)
    assert.strictEqual(error.explained, true)
    assert.strictEqual(error.message, 'docker_not_running')
  })
})
