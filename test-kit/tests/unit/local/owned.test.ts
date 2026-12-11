import assert from 'node:assert/strict'
import test from 'node:test'

import { deferred } from '../../../src/helpers.ts'
import { ownedResources } from '../../../src/owned.ts'

/** A fixture, and a user of it that is still running when its test ends. */
function fixtureWithLateUser() {
  const events: string[] = []
  let disposed = false
  const running = deferred()
  const fixture = {
    dispose: async () => {
      disposed = true
      events.push('fixture disposed')
    },
  }
  // The user still holds the fixture until it is stopped, as a turn or tool server does.
  const stopUser = async () => {
    running.resolve()
    await running.promise
    events.push(disposed ? 'user stopped after its fixture was gone' : 'user stopped')
  }
  return { events, fixture, stopUser }
}

test('a fixture registered before its user is released after it', async (t) => {
  const { events, fixture, stopUser } = fixtureWithLateUser()
  await t.test('acquires the fixture, then a user of it', async (inner) => {
    const own = ownedResources(inner)
    own(fixture.dispose)
    own(stopUser)
  })
  assert.deepEqual(events, ['user stopped', 'fixture disposed'])
})
