import { test } from 'node:test'
import assert from 'node:assert/strict'
import pg from 'pg'
import { RawOutputConnection } from '#/agents/raw-output-storage.ts'

// TODO(#657): it fakes its only seam, so it belongs in unit once the client can be injected.

test('a dial that completes after its deadline, before the timer runs, is refused and ended', async (t) => {
  const connect = pg.Client.prototype.connect
  const end = pg.Client.prototype.end
  let ended = 0
  t.after(() => {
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

  await assert.rejects(RawOutputConnection.open('postgres://unused@localhost/x', until), /deadline/)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(ended, 1)
})
