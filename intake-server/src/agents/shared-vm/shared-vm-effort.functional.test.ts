import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import { guestTurn } from '#test/support/guest-turn.ts'

useSystemClock()

describe('shared-vm-effort', () => {
  test(
    "a guest turn passes its sealed effort to the CLI, and the guest's report is recorded",
    { timeout: 60_000 },
    async (t) => {
      const run = await guestTurn(t)
      assert.strictEqual(run.served.status, 'fulfilled')
      assert.deepEqual(
        run.outcome,
        { status: 'fulfilled', value: 'finished' },
        JSON.stringify(run.events),
      )
      const args = run.events.find((event) => event.event === 'claude-args')
      assert.deepEqual(args, { event: 'claude-args', model: 'claude-opus-5-5', effort: 'max' })
      assert.strictEqual(run.sentEffort, 'max')
    },
  )

  test(
    'a guest reporting an effort its input did not seal is refused and nothing is recorded',
    { timeout: 60_000 },
    async (t) => {
      const run = await guestTurn(t, {
        runNative: async (_context, _opening, request) => {
          await request({
            provider: { providerSessionId: 'guest-session', actualModel: 'claude-x' },
          })
          await request({ sentEffort: 'low' })
        },
      })
      // The coordinator closes the turn, which then waits for the guest's proof that it stopped.
      assert.strictEqual(run.outcome.status, 'rejected')
      assert.match(String((run.outcome as PromiseRejectedResult).reason), /reap/)
      assert.strictEqual(run.sentEffort, null)
    },
  )
})
