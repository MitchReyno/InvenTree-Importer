import { useSystemClock } from '#test/support/clocks.ts'
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { loggedErrorLine } from '#test/support/logs.ts'
import { parseDevState } from './state.ts'

useSystemClock()

describe('state', () => {
  // Neither matches a redactor shape, so only their registration can hide them.
  const STATE_PASSWORD = 'Hq4wZ9nT2xLp7Vm3'
  const CHANNEL_SECRET = 'cS5bN8kR1yQe6Wd0'

  test("the dev state file's URL passwords and channel secret are hidden once it is read", async () => {
    const text = JSON.stringify({
      mediaUrl: `postgres://intake_media:${STATE_PASSWORD}@127.0.0.1:5432/intake_dev`,
      channelSecret: CHANNEL_SECRET,
    })
    // An incomplete state is refused, but its credentials were registered when it was parsed.
    await assert.rejects(parseDevState('/nonexistent', text))

    const line = loggedErrorLine(
      new Error(`worker refused ${STATE_PASSWORD} with ${CHANNEL_SECRET}`),
    )
    assert.equal(line.includes(STATE_PASSWORD), false, line)
    assert.equal(line.includes(CHANNEL_SECRET), false, line)
  })
})
