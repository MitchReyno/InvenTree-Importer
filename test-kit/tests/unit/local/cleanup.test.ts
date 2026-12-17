import { assert } from '@invimport/test-kit/assert'
import { expect, describe, test } from 'vitest'

import {
  cleanupScope,
  deferred,
  testCleanup,
  testStep,
  type TestCleanup,
} from '../../../src/index.ts'
import { check, fc } from '../../../src/sequence.ts'

describe('cleanupScope', () => {
  test('runs the cleanup in registration order once the work returns, and answers its result', async () => {
    const order: string[] = []

    const result = await cleanupScope(async (t) => {
      t.after(() => order.push('first'))
      t.after(async () => {
        await Promise.resolve()
        order.push('second')
      })
      order.push('work')
      return 7
    })

    assert.strictEqual(result, 7)
    assert.deepEqual(order, ['work', 'first', 'second'])
  })

  test('runs the cleanup when the work throws, and throws what the work threw', async () => {
    const order: string[] = []

    const work = cleanupScope(async (t) => {
      t.after(() => order.push('cleaned'))
      throw new Error('work failed')
    })

    await expect(work).rejects.toThrow(/work failed/)
    assert.deepEqual(order, ['cleaned'])
  })

  test('a cleanup that throws stops the rest, as a test end does', async () => {
    const order: string[] = []

    const work = cleanupScope(async (t) => {
      t.after(() => {
        throw new Error('cleanup failed')
      })
      t.after(() => order.push('never'))
    })

    await expect(work).rejects.toThrow(/cleanup failed/)
    assert.deepEqual(order, [])
  })

  test('keeps both errors when the work and then its cleanup fail', async () => {
    const workFailure = new Error('work failed')
    const cleanupFailure = new Error('cleanup failed')

    const work = cleanupScope(async (t) => {
      t.after(() => {
        throw cleanupFailure
      })
      throw workFailure
    })

    await expect(work).rejects.toSatisfy(
      (value) =>
        ((error: unknown) => {
          assert.ok(error instanceof AggregateError)
          assert.deepEqual(error.errors, [workFailure, cleanupFailure])
          assert.strictEqual(error.cause, workFailure)
          return true
        })(value) === true,
    )
  })

  test('each scope runs only its own cleanup, an inner one first', async () => {
    const order: string[] = []

    await cleanupScope(async (outer) => {
      outer.after(() => order.push('outer'))
      await cleanupScope(async (inner) => {
        inner.after(() => order.push('inner'))
      })
      order.push('between')
    })

    assert.deepEqual(order, ['inner', 'between', 'outer'])
  })

  test('a step answers its result and cleans up before the next step starts', async (t) => {
    const order: string[] = []

    const first = await testStep(t, 'first', async (step) => {
      step.after(() => order.push('first cleaned'))
      return 'done'
    })
    await testStep(t, 'second', async () => {
      order.push('second ran')
    })

    assert.strictEqual(first, 'done')
    assert.deepEqual(order, ['first cleaned', 'second ran'])
  })

  test('a failed step is named, keeps its own error as the cause and still cleans up', async (t) => {
    const failure = new Error('refused')
    const order: string[] = []

    const step = testStep(t, 'the refusal', async (inner) => {
      inner.after(() => order.push('cleaned'))
      throw failure
    })

    await expect(step).rejects.toSatisfy(
      (value) =>
        ((error: unknown) => {
          assert.ok(error instanceof Error)
          assert.strictEqual(error.message, 'test_step_failed: the refusal')
          assert.strictEqual(error.cause, failure)
          return true
        })(value) === true,
    )
    assert.deepEqual(order, ['cleaned'])
  })

  test("a step that never returns is cleaned up when its test ends, before the test's own cleanup", async () => {
    const order: string[] = []
    // A Vitest context: hooks run last-registered first when the test ends.
    const finished: (() => void | Promise<void>)[] = []
    const parent = { onTestFinished: (fn: () => void | Promise<void>) => void finished.push(fn) }
    testCleanup(parent).after(() => order.push('the test'))

    void testStep(parent, 'stalled', (step) => {
      step.after(() => order.push('the step'))
      return new Promise(() => {})
    })
    await Promise.resolve()
    for (const hook of finished.reverse()) {
      await hook()
    }

    assert.deepEqual(order, ['the step', 'the test'])
  })

  test('cleanup a step ran itself does not run again when its test ends', async () => {
    const order: string[] = []
    const finished: (() => void | Promise<void>)[] = []
    const parent = { onTestFinished: (fn: () => void | Promise<void>) => void finished.push(fn) }

    await testStep(parent, 'done', async (step) => {
      step.after(() => order.push('the step'))
    })
    for (const hook of finished.reverse()) {
      await hook()
    }

    assert.deepEqual(order, ['the step'])
  })

  test("under the built-in runner's context the test's end runs the step's cleanup too", async () => {
    const order: string[] = []
    const ended: (() => Promise<void>)[] = []
    const parent = { after: (fn: () => Promise<void>) => void ended.push(fn) }

    void cleanupScope((step) => {
      step.after(() => order.push('the step'))
      return new Promise(() => {})
    }, parent)
    await Promise.resolve()
    for (const hook of ended) {
      await hook()
    }

    assert.deepEqual(order, ['the step'])
    await expect(cleanupScope(async () => {}, {})).rejects.toThrow(/test_cleanup_context/)
  })
})

describe('a scope whose test ends before its step does', () => {
  /** A Vitest-shaped context whose end the test fires by hand. */
  function endable() {
    let end: (() => void | Promise<void>) | undefined
    const parent = { onTestFinished: (fn: () => void | Promise<void>) => void (end = fn) }

    return { parent, end: () => Promise.resolve(end?.()) }
  }

  const turn = () => new Promise<void>((resolve) => setImmediate(resolve))

  test('a hook the step registers after its test ended runs as it arrives', async () => {
    const order: string[] = []
    const { parent, end } = endable()
    const setUp = deferred()

    void cleanupScope(async (step) => {
      await setUp.promise
      step.after(() => order.push('the listener'))
      return new Promise(() => {})
    }, parent)
    await end()
    assert.deepEqual(order, [])

    setUp.resolve()
    await turn()
    assert.deepEqual(order, ['the listener'])
  })

  test("the test's end waits for cleanup the step already started, and runs what is left", async () => {
    const order: string[] = []
    const { parent, end } = endable()
    const closing = deferred()

    const scope = cleanupScope(async (step) => {
      step.after(async () => {
        order.push('first started')
        await closing.promise
        order.push('first done')
      })
      step.after(() => order.push('second'))
    }, parent)
    await turn()
    let ended = false
    const atEnd = end().then(() => (ended = true))
    await turn()
    assert.deepEqual([order, ended], [['first started'], false])

    closing.resolve()
    await Promise.all([scope, atEnd])
    assert.deepEqual(order, ['first started', 'first done', 'second'])
  })

  test("a hook that arrives just as a run finishes still holds the test's end", async () => {
    // Each depth registers the late hook a turn of the microtask queue later than the last.
    for (let depth = 0; depth < 8; depth++) {
      const order: string[] = []
      const { parent, end } = endable()
      const closing = deferred()
      const lateHook = async () => {
        order.push('late started')
        await closing.promise
        order.push('late done')
      }

      void cleanupScope((step) => {
        step.after(() => {
          let wait = Promise.resolve()
          for (let turns = 0; turns < depth; turns++) {
            wait = wait.then(() => {})
          }
          void wait.then(() => step.after(lateHook))
        })
        return new Promise(() => {})
      }, parent)
      const atEnd = end().then(() => order.push('end answered'))
      await turn()
      closing.resolve()
      await atEnd
      await turn()

      // Answered before the hook arrived or after it finished, never between.
      assert.notDeepEqual(order, ['late started', 'end answered', 'late done'], `depth ${depth}`)
      assert.strictEqual(order.length, 3, `depth ${depth}`)
    }
  })

  type Event = { kind: 'register'; slow: boolean } | { kind: 'end' | 'return' | 'throw' | 'finish' }

  const EVENT: fc.Arbitrary<Event> = fc.oneof(
    { weight: 4, arbitrary: fc.record({ kind: fc.constant('register'), slow: fc.boolean() }) },
    { weight: 3, arbitrary: fc.record({ kind: fc.constant('finish') }) },
    { weight: 1, arbitrary: fc.record({ kind: fc.constantFrom('end', 'return', 'throw') }) },
  ) as fc.Arbitrary<Event>

  // The rule: once the scope has ended, by its step settling or its test ending, every hook runs
  // exactly once, one at a time, in the order registered, and neither end is answered mid-run.
  test('any order of registering, ending and settling runs each hook once, in order, one at a time', async () => {
    await check(
      'test-kit/cleanup-scope',
      'events',
      [fc.array(EVENT, { maxLength: 24 })],
      async (events) => {
        const { parent, end } = endable()
        const work = deferred()
        const started: number[] = []
        let registered = 0
        let active: ReturnType<typeof deferred<void>> | undefined
        let scopeEnded = false
        let settled = false
        let handle: TestCleanup | undefined
        const broken: string[] = []
        const idle = (who: string) => () => {
          if (active || started.length !== registered) {
            broken.push(`${who} was answered during a run`)
          }
        }

        const scope = cleanupScope((step) => {
          handle = step
          return work.promise
        }, parent).then(idle('the step'), idle('the step'))
        let atEnd: Promise<void> | undefined

        const fire = (event: Event) => {
          if (event.kind === 'register') {
            const id = registered++
            handle?.after(() => {
              if (active) {
                broken.push(`hook ${id} started during another`)
              }
              if (!scopeEnded) {
                broken.push(`hook ${id} ran before the scope ended`)
              }
              started.push(id)
              if (event.slow) {
                const running = deferred()
                active = running
                return running.promise.then(() => void (active = undefined))
              }
            })
          } else if (event.kind === 'finish') {
            active?.resolve()
          } else if (event.kind === 'end') {
            scopeEnded = true
            atEnd ??= end().then(idle('the test'))
          } else if (!settled) {
            scopeEnded = true
            settled = true
            if (event.kind === 'return') {
              work.resolve()
            } else {
              work.reject(new Error('the step failed'))
            }
          }
        }

        for (const event of events) {
          fire(event)
          await turn()
        }
        // Whatever the sequence left open now ends: the test, then each hook still running.
        fire({ kind: 'end' })
        for (let turns = 0; turns < 100 && (started.length < registered || active); turns++) {
          active?.resolve()
          await turn()
        }
        await atEnd
        if (settled) {
          await scope
        }

        assert.deepEqual(started, [...Array(registered).keys()])
        assert.deepEqual(broken, [])
      },
    )
  })
})

// The pair below is one scenario on the real runner: the first case times out inside a step, and
// the second reads what the first's end released.
describe('a step whose test times out', () => {
  const released: string[] = []

  test.fails('the test ends inside the step', { timeout: 50 }, async (t) => {
    await testStep(t, 'stalled', (step) => {
      step.after(() => released.push('the step'))
      return new Promise(() => {})
    })
  })

  test("the step's cleanup ran when that test ended", () => {
    assert.deepEqual(released, ['the step'])
  })
})
