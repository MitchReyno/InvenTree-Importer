import { assert } from '@invimport/test-kit/assert'
import { expect, describe, test } from 'vitest'

import { testCleanup } from '../../../src/cleanup.ts'
import { deferred } from '../../../src/helpers.ts'
import { ownedResources, ownedTask } from '../../../src/owned.ts'

// Each pair's first case acquires and ends; its second checks what that end released.

describe('a fixture registered before its user is released after it', () => {
  const events: string[] = []
  let disposed = false

  test('acquires the fixture, then a user of it', (t) => {
    const own = ownedResources(t)
    own(async () => {
      disposed = true
      events.push('fixture disposed')
    })
    // The user still holds the fixture until it is stopped, as a turn or tool server does.
    own(async () => {
      events.push(disposed ? 'user stopped after its fixture was gone' : 'user stopped')
    })
  })

  test('the user stopped first', () => {
    assert.deepEqual(events, ['user stopped', 'fixture disposed'])
  })
})

describe('an owned task still running when its test ends is aborted and joined before its fixture goes', () => {
  const events: string[] = []
  let task: Promise<string> | undefined

  test('acquires a fixture and starts a task on it', (t) => {
    const own = ownedResources(t)
    own(async () => {
      events.push('fixture disposed')
    })
    task = ownedTask(own, (signal) => {
      const settled = deferred<string>()
      signal.addEventListener('abort', () => {
        setTimeout(() => {
          events.push('task settled')
          settled.reject(new Error('aborted'))
        }, 20)
      })
      return settled.promise
    })
  })

  test('the task settled before the fixture went', async () => {
    assert.deepEqual(events, ['task settled', 'fixture disposed'])
    await expect(task!).rejects.toThrow(/aborted/)
  })
})

describe('cleanup registered through testCleanup', () => {
  const order: string[] = []

  test('registers hooks through two adapters and one directly', (t) => {
    testCleanup(t).after(() => {
      order.push('first')
    })
    t.onTestFinished(() => {
      order.push('direct')
    })
    testCleanup(t).after(async () => {
      order.push('second')
    })
  })

  test('ran the adapters’ hooks in registration order, as one Vitest hook', () => {
    assert.deepEqual(order, ['direct', 'first', 'second'])
  })

  test('a hook that throws stops the hooks registered after it', async () => {
    const finished: (() => void | Promise<void>)[] = []
    const context = {
      onTestFinished: (fn: () => void | Promise<void>) => void finished.push(fn),
    }
    const ran: string[] = []
    testCleanup(context).after(() => {
      ran.push('first')
    })
    testCleanup(context).after(() => {
      throw new Error('second failed')
    })
    testCleanup(context).after(() => {
      ran.push('third')
    })
    assert.strictEqual(finished.length, 1)
    await expect(async () => finished[0]()).rejects.toThrow(/second failed/)
    assert.deepEqual(ran, ['first'])
  })

  test('a built-in runner context registers each hook itself', () => {
    const hooks: (() => unknown)[] = []
    const context = { after: (fn: () => unknown) => void hooks.push(fn) }
    const first = () => 1
    const second = () => 2
    testCleanup(context).after(first)
    testCleanup(context).after(second)
    assert.deepEqual(hooks, [first, second])
  })

  test('a context of neither runner is refused', () => {
    assert.throws(() => testCleanup({}), /test_cleanup_context/)
  })
})

describe('a retried test registers its cleanup again', () => {
  test('each attempt gets its own hook', async () => {
    // Vitest reuses a test's context for a retry and drops the hooks of the attempt before.
    const finished: (() => void | Promise<void>)[] = []
    const context = {
      onTestFinished(fn: () => void | Promise<void>) {
        finished.push(fn)
      },
    }
    const ran: string[] = []
    testCleanup(context).after(() => ran.push('first attempt'))
    await finished[0]?.()
    testCleanup(context).after(() => ran.push('second attempt'))
    assert.strictEqual(finished.length, 2)
    await finished[1]?.()
    assert.deepEqual(ran, ['first attempt', 'second attempt'])
  })
})
