import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { expect, test, describe } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import pg from 'pg'
import { RawOutputConnection } from '#/agents/raw-output-storage.service.ts'

useSystemClock()

describe('raw-output-storage.raw-output-connection-open', () => {
  test('a dial that completes after its deadline, before the timer runs, is refused and ended', async (t) => {
    const connect = pg.Client.prototype.connect
    const end = pg.Client.prototype.end
    let ended = 0
    testCleanup(t).after(() => {
      pg.Client.prototype.connect = connect
      pg.Client.prototype.end = end
    })
    const until = performance.now() + 5
    pg.Client.prototype.connect = function () {
      // The dial completes only once its deadline has passed, with the timer not yet run.
      while (performance.now() < until + 20) {
        /* busy: an event-loop stall */
      }
      return Promise.resolve()
    } as typeof connect
    pg.Client.prototype.end = function () {
      ended += 1
      return Promise.resolve()
    } as typeof end

    await expect(RawOutputConnection.open('postgres://unused@localhost/x', until)).rejects.toThrow(
      /deadline/,
    )
    await new Promise((resolve) => setImmediate(resolve))
    assert.strictEqual(ended, 1)
  })
})
