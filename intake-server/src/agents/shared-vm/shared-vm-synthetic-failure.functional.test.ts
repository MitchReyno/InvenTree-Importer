import { useSystemClock } from '#test/support/clocks.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { guestTurn } from '#test/support/guest-turn.ts'
import { describe } from 'node:test'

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
      assert.equal(ran, 1)
      assert.equal(
        run.served.status,
        'fulfilled',
        String((run.served as PromiseRejectedResult).reason),
      )
      // The coordinator settles the turn from the guest's final frame instead of waiting on it.
      assert.equal(
        run.outcome.status,
        'fulfilled',
        String((run.outcome as PromiseRejectedResult).reason),
      )
      assert.equal((run.outcome as PromiseFulfilledResult<unknown>).value, 'failed')
      assert.match(run.journal, /\nagent_turn_failed\n$/)
    },
  )
})
