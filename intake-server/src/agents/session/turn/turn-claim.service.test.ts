import { assert, describe, test } from 'vitest'
import { isIdleClaim, isStartedTurn, type TurnClaim } from './turn-claim.service.ts'

describe('what a claim came to', () => {
  const turn = { turnCount: 1n } as Exclude<TurnClaim, string | undefined | readonly unknown[]>

  test('only a claimed turn is one to drive', () => {
    assert.isTrue(isStartedTurn(turn))
    for (const claimed of [
      undefined,
      'waiting',
      'paused',
      'archived',
      'cancelled',
      ['idle', 'finished'],
    ] as TurnClaim[]) {
      assert.isFalse(isStartedTurn(claimed), String(claimed))
    }
  })

  test('only a session put back idle has the state it settled in', () => {
    assert.isTrue(isIdleClaim(['idle', 'waiting_input']))
    assert.isFalse(isIdleClaim(turn))
    assert.isFalse(isIdleClaim('cancelled'))
  })
})
