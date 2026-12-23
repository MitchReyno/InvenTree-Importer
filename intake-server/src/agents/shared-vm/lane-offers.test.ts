import { assert, describe, test } from 'vitest'
import { offerRoute, outdatedOfferRoute } from './lane-offers.ts'

describe('lane-offers', () => {
  test('a lane offer names a known route only', () => {
    assert.strictEqual(offerRoute('bench-lane/2 claude subscription tools'), 'claude:tools')
    assert.strictEqual(offerRoute('bench-lane/2 codex subscription plain'), 'codex:plain')
    assert.strictEqual(offerRoute('bench-lane/2 none none plain'), 'none:plain')
    assert.strictEqual(offerRoute('bench-lane/2 claude api_key plain'), 'claude-key:plain')
    assert.strictEqual(offerRoute('bench-lane/2 codex api_key tools'), 'codex-key:tools')
    for (const line of [
      'bench-lane/1 claude tools',
      'bench-lane/2 claude tools',
      'bench-lane/2 none none tools',
      'bench-lane/2 none subscription plain',
      'bench-lane/2 x subscription tools',
      'bench-lane/2 claude subscription tools ',
    ]) {
      assert.strictEqual(offerRoute(line), undefined, line)
    }
  })

  test("an earlier relay's offer is refused but still names its route", () => {
    assert.strictEqual(outdatedOfferRoute('bench-lane/1 claude tools'), 'claude:tools')
    assert.strictEqual(outdatedOfferRoute('bench-lane/1 none plain'), 'none:plain')
    for (const line of [
      'bench-lane/2 claude subscription tools',
      'bench-lane/2 claude tools',
      'bench-lane/3 claude tools',
      'bench-lane/0 claude tools',
      'bench-lane/01 claude tools',
      'bench-lane/1 x tools',
      'bench-lane/1 claude tools ',
      'bench-lane-x/1 claude tools',
      'bench-provider-status/1 claude tools',
      '',
    ]) {
      assert.strictEqual(outdatedOfferRoute(line), undefined, line)
    }
  })
})
