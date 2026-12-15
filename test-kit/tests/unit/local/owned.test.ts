import assert from 'node:assert/strict'
import { test } from 'vitest'

import { deferred } from '../../../src/helpers.ts'
import { ownedResources, ownedTask, settlesWithin } from '../../../src/owned.ts'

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

/** A test context whose cleanup the case runs itself, standing in for a finished test. */
function finishedTest() {
  let release: (() => Promise<void>) | undefined
  return { after: (fn: () => Promise<void>) => (release = fn), finish: () => release!() }
}

test('a fixture registered before its user is released after it', async () => {
  const { events, fixture, stopUser } = fixtureWithLateUser()
  const inner = finishedTest()
  const own = ownedResources(inner)
  own(fixture.dispose)
  own(stopUser)
  await inner.finish()
  assert.deepEqual(events, ['user stopped', 'fixture disposed'])
})

test('an owned task still running when its test fails is aborted and joined before its fixture goes', async () => {
  const events: string[] = []
  const inner = finishedTest()
  const own = ownedResources(inner)
  own(async () => {
    events.push('fixture disposed')
  })
  const task = ownedTask(own, (signal) => {
    const settled = deferred<string>()
    signal.addEventListener('abort', () => {
      setTimeout(() => {
        events.push('task settled')
        settled.reject(new Error('aborted'))
      }, 20)
    })
    return settled.promise
  })
  task.catch(() => {})
  await inner.finish()
  assert.deepEqual(events, ['task settled', 'fixture disposed'])
  await assert.rejects(task, /aborted/)
})

test('an owned task that ignores its abort keeps what was acquired before it', async () => {
  const events: string[] = []
  let release: (() => Promise<void>) | undefined
  const own = ownedResources({ after: (fn) => (release = fn) })
  own(async () => {
    events.push('fixture disposed')
  })
  ownedTask(own, () => new Promise<never>(() => {}), 20)
  await assert.rejects(release!(), (error: Error) => {
    assert.match(error.message, /^test_cleanup_stopped: 1 earlier resources kept$/)
    assert.equal((error.cause as Error).message, 'task_not_joined')
    return true
  })
  assert.deepEqual(events, [])
})

test('an owned task that already finished releases at once', async () => {
  let aborted = false
  const inner = finishedTest()
  const own = ownedResources(inner)
  const value = await ownedTask(own, async (signal) => {
    signal.addEventListener('abort', () => {
      aborted = true
    })
    return 7
  })
  assert.equal(value, 7)
  await inner.finish()
  assert.equal(aborted, true)
})

test('a deadline that loses leaves no timer behind', async () => {
  const before = process.getActiveResourcesInfo().filter((kind) => kind === 'Timeout').length
  assert.equal(await settlesWithin(Promise.resolve(), 60_000), true)
  assert.equal(await settlesWithin(Promise.reject(new Error('settled')), 60_000), true)
  const after = process.getActiveResourcesInfo().filter((kind) => kind === 'Timeout').length
  assert.equal(after, before)
})

test('a deadline that wins reports the promise unsettled', async () => {
  assert.equal(await settlesWithin(new Promise(() => {}), 5), false)
})
