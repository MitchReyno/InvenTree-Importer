import { useSystemClock } from '#test/support/clocks.ts'
// A VM turn's raw output record from the real guest's CLI to a stored row, through the real
// coordinator and runner: the direct route's API key and capability are redacted, its text kept.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { guestTurn } from '#test/support/guest-turn.ts'
import { describe } from 'node:test'

useSystemClock()

describe('shared-vm-raw-output', () => {
  test('a direct VM turn stores its record with its credentials redacted and its text kept', async (t) => {
    const turn = await guestTurn(t, { mode: 'raw-output-nested', rawOutput: true })
    assert.equal(turn.outcome.status, 'fulfilled')
    assert.equal(turn.records.length, 1)
    const { capture, settled_state: state } = turn.records[0]
    assert.equal(state, 'finished')
    // The fake CLI printed its API key (guest-turn.ts sets `test-key`) and its capability.
    assert.ok(capture.includes('printed'), 'the text around the credentials is kept')
    assert.ok(!capture.includes('test-key'), 'the API key is redacted')
    assert.ok(capture.includes('ordinary stderr diagnostic'))
    assert.ok(capture.includes('[redacted: ANTHROPIC_API_KEY]'))
    // Unicode-only decoding used to leave the key's characters separated by slashes.
    assert.ok(!capture.replaceAll('\\', '').includes('test-key'))
    assert.ok(
      capture.includes('canary reasoning [redacted: INTAKE_TOOL_CAPABILITY]'),
      'reasoning is kept, with the capability in it redacted',
    )
  })
})
