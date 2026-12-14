import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  dockerDaemonDown,
  dockerNotRunning,
  isDockerNotRunning,
  requireDockerDaemon,
  runner,
} from '#/dev/docker-cli.ts'
import { describe } from 'node:test'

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
    assert.equal(dockerDaemonDown(STOPPED), true)
    assert.equal(dockerDaemonDown(NEWER_CLIENT), true)
    assert.equal(
      dockerDaemonDown(
        'error during connect: this error may indicate that the docker daemon is not running',
      ),
      true,
    )
    assert.equal(dockerDaemonDown(DENIED), false)
    assert.equal(dockerDaemonDown('Error response from daemon: conflict'), false)
    assert.equal(dockerDaemonDown(''), false)
  })

  test('requireDockerDaemon refuses only a stopped engine', async () => {
    const stopped = await fakeDocker(`#!/bin/sh
echo ${JSON.stringify(STOPPED)} >&2
exit 1
`)
    assert.throws(
      () => requireDockerDaemon(stopped, {}),
      (error) => isDockerNotRunning(error) && error.explained === false,
    )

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
    assert.throws(() => runner(stopped, {})('ps'), isDockerNotRunning)

    const missing = await fakeDocker(`#!/bin/sh
echo 'Error: No such container: absent' >&2
exit 1
`)
    assert.throws(
      () => runner(missing, {})('inspect', 'absent'),
      (error) => !isDockerNotRunning(error),
    )
  })

  test('an explained refusal is the same code with the sentence already printed', () => {
    const error = dockerNotRunning(true)
    assert.equal(isDockerNotRunning(error), true)
    assert.equal(error.explained, true)
    assert.equal(error.message, 'docker_not_running')
  })
})
