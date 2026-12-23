import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, describe, test } from 'vitest'
import { loggedErrorLine } from '#test/support/logs.ts'
import { parseDevState } from './state.ts'

useSystemClock()

describe('state', () => {
  // Neither matches a redactor shape, so only their registration can hide them.
  const STATE_PASSWORD = 'Hq4wZ9nT2xLp7Vm3'
  const CHANNEL_SECRET = 'cS5bN8kR1yQe6Wd0'
  const READ_KEY = 'rK3mJ7pX9sTb2Fq8'

  test("the dev state file's URL passwords, channel secret and reader token are hidden once it is read", async () => {
    const text = JSON.stringify({
      mediaUrl: `postgres://intake_media:${STATE_PASSWORD}@127.0.0.1:5432/intake_dev`,
      channelSecret: CHANNEL_SECRET,
      readKey: READ_KEY,
    })
    // An incomplete state is refused, but its credentials were registered when it was parsed.
    await expect(parseDevState('/nonexistent', text)).rejects.toThrow()

    const line = loggedErrorLine(
      new Error(`worker refused ${STATE_PASSWORD} with ${CHANNEL_SECRET} and ${READ_KEY}`),
    )
    assert.strictEqual(line.includes(STATE_PASSWORD), false, line)
    assert.strictEqual(line.includes(CHANNEL_SECRET), false, line)
    assert.strictEqual(line.includes(READ_KEY), false, line)
  })

  test('a dev state malformed at a credential is refused without quoting it', async () => {
    // Its own value, so no other test has registered it for redaction.
    const text = '{"channelSecret":Zq7unregistered0123456789}'
    assert.throws(() => JSON.parse(text) as unknown, /Zq7/, undefined, 'the parser quotes it')

    const error: unknown = await parseDevState('/nonexistent', text).catch(
      (caught: unknown) => caught,
    )
    assert.instanceOf(error, Error)
    assert.strictEqual(error.message, 'invalid_dev_state')
    assert.isUndefined(error.cause)
    assert.notInclude(loggedErrorLine(error), 'Zq7')
  })
})
