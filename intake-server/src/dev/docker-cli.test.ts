import { assert, describe, test } from 'vitest'
import { DOCKER_NOT_RUNNING, DockerNotRunningError } from '#/dev/docker-cli.ts'
import { IntakeError } from '#/errors/intake-error.ts'

describe('docker-cli', () => {
  test('a stopped-engine error is an IntakeError with the docker_not_running code', () => {
    const unexplained = new DockerNotRunningError()
    assert.ok(unexplained instanceof DockerNotRunningError)
    assert.ok(unexplained instanceof IntakeError)
    assert.strictEqual(unexplained.message, DOCKER_NOT_RUNNING)
    assert.strictEqual(unexplained.code, 'docker_not_running')
    assert.strictEqual(unexplained.name, 'DockerNotRunningError')
    assert.strictEqual(unexplained.explained, false)

    const explained = new DockerNotRunningError(true)
    assert.strictEqual(explained.explained, true)
    assert.strictEqual(explained.message, DOCKER_NOT_RUNNING)
  })
})
