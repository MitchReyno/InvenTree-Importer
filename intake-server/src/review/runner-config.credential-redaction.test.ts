import { useSystemClock } from '#test/support/clocks.ts'
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { loggedErrorLine } from '#test/support/logs.ts'
import { parseRunnerConfig } from './runner-config.ts'

useSystemClock()

describe('runner-config', () => {
  // Neither matches a redactor shape, so only their registration can hide them.
  const RUNNER_PASSWORD = 'Rf2mJ7tK9pXz4Gb1'
  const RUNNER_CREDENTIAL = 'Pc6vB3nY8qLs5Hd2'

  test("the runner config's database passwords and inventory credential are hidden once it is parsed", () => {
    const text = JSON.stringify({
      runnerDatabaseUrl: `postgres://intake_runner:${RUNNER_PASSWORD}@127.0.0.1:5432/intake`,
      profile: { credential: RUNNER_CREDENTIAL },
    })
    assert.throws(() => parseRunnerConfig(text))

    const line = loggedErrorLine(
      new Error(`runner refused ${RUNNER_PASSWORD} with ${RUNNER_CREDENTIAL}`),
    )
    assert.equal(line.includes(RUNNER_PASSWORD), false, line)
    assert.equal(line.includes(RUNNER_CREDENTIAL), false, line)
  })
})
