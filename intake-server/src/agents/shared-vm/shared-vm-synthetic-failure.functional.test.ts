import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import { guestTurn } from '#test/support/guest-turn.ts'

useSystemClock()

describe('shared-vm-synthetic-failure', () => {
  test(
    'a synthetic turn that throws in the guest is journaled and reported as a failed turn',
    { timeout: 60_000 },
    async (t) => {
      let ran = 0
      const run = await guestTurn(t, {
        runSynthetic: async () => {
          ran++
          throw new Error('synthetic_batch_read_failed')
        },
      })
      assert.strictEqual(ran, 1)
      assert.strictEqual(
        run.served.status,
        'fulfilled',
        String((run.served as PromiseRejectedResult).reason),
      )
      // The coordinator settles the turn from the guest's final frame instead of waiting on it.
      assert.strictEqual(
        run.outcome.status,
        'fulfilled',
        String((run.outcome as PromiseRejectedResult).reason),
      )
      assert.strictEqual((run.outcome as PromiseFulfilledResult<unknown>).value, 'failed')
      assert.match(run.journal, /\nagent_turn_failed\n$/)
    },
  )
})
