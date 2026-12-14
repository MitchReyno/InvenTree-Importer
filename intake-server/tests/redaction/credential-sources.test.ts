import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Pool } from 'pg'
import { recordingLog } from '#/events/log.ts'
import { ensureAgentWriter } from '#/dev/agent-writer.ts'
import { parseDevState } from '#/dev/state.ts'
import { parseRunnerConfig } from '#/review/runner-config.ts'
import { describe } from 'node:test'

describe('credential-sources', () => {
  // None of these matches a redactor shape, so only their registration can hide them.
  const STATE_PASSWORD = 'Hq4wZ9nT2xLp7Vm3'
  const CHANNEL_SECRET = 'cS5bN8kR1yQe6Wd0'
  const RUNNER_PASSWORD = 'Rf2mJ7tK9pXz4Gb1'
  const RUNNER_CREDENTIAL = 'Pc6vB3nY8qLs5Hd2'

  /** The error record a process would log for this failure, as one line. */
  function logged(error: unknown) {
    const log = recordingLog({ role: 'test' })
    log.write('process_stopped', { error })
    return log.lines[0]!
  }

  test('a generated writer password is hidden when the statement that sets it fails quoting it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agent-writer-'))
    let password = ''
    // Fails the role statement with a message that repeats its password bare.
    const pool = {
      query: async (sql: string) => {
        password = /'([0-9a-f]{48})'/.exec(sql)?.[1] ?? ''
        throw new Error(`role statement refused near ${password}`)
      },
    } as unknown as Pool
    try {
      const error = await ensureAgentWriter(
        pool,
        root,
        'postgres://admin@127.0.0.1:5432/intake_credentials',
      ).then(
        () => assert.fail('the writer was created'),
        (failure: unknown) => failure,
      )

      assert.equal(password.length, 48)
      const line = logged(error)
      assert.equal(line.includes(password), false, line)
      assert.match(line, /role statement refused near \[redacted: database password\]/)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test("the dev state file's URL passwords and channel secret are hidden once it is read", async () => {
    const text = JSON.stringify({
      mediaUrl: `postgres://intake_media:${STATE_PASSWORD}@127.0.0.1:5432/intake_dev`,
      channelSecret: CHANNEL_SECRET,
    })
    // An incomplete state is refused, but its credentials were registered when it was parsed.
    await assert.rejects(parseDevState('/nonexistent', text))

    const line = logged(new Error(`worker refused ${STATE_PASSWORD} with ${CHANNEL_SECRET}`))
    assert.equal(line.includes(STATE_PASSWORD), false, line)
    assert.equal(line.includes(CHANNEL_SECRET), false, line)
  })

  test("the runner config's database passwords and inventory credential are hidden once it is parsed", () => {
    const text = JSON.stringify({
      runnerDatabaseUrl: `postgres://intake_runner:${RUNNER_PASSWORD}@127.0.0.1:5432/intake`,
      profile: { credential: RUNNER_CREDENTIAL },
    })
    assert.throws(() => parseRunnerConfig(text))

    const line = logged(new Error(`runner refused ${RUNNER_PASSWORD} with ${RUNNER_CREDENTIAL}`))
    assert.equal(line.includes(RUNNER_PASSWORD), false, line)
    assert.equal(line.includes(RUNNER_CREDENTIAL), false, line)
  })
})
