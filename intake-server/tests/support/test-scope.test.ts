import { test } from 'node:test'
import assert from 'node:assert/strict'
import { testScope } from '#test/support/test-scope.ts'
import { describe } from 'node:test'

describe('test-scope', () => {
  /** A scope whose teardown the test runs itself, with short joins. */
  function scopeUnderTest() {
    const hooks: (() => Promise<void>)[] = []
    const scope = testScope(
      { after: (hook) => void hooks.push(hook as () => Promise<void>) },
      { joinMs: { beforeClose: 50, afterClose: 50 } },
    )
    return { scope, teardown: () => hooks[0]() }
  }

  test('teardown releases gates, joins work, closes sockets, then disposes newest first', async () => {
    const { scope, teardown } = scopeUnderTest()
    const order: string[] = []
    scope.resource(() => order.push('directory'))
    scope.resource(() => order.push('database'))
    const gate = scope.gate()
    // Held until its gate opens, then rejects: joined and observed, never unhandled.
    scope.start(
      gate.held.then(() => {
        order.push('work settled')
        throw new Error('rejected after release')
      }),
    )
    const closed = new Promise<void>((resolve) =>
      scope.socket({ destroy: () => (order.push('socket closed'), resolve()) }),
    )
    // Ended only by its connection closing, as a guest's read is.
    scope.start(closed.then(() => order.push('read ended')))
    await teardown()
    assert.deepEqual(order, [
      'work settled',
      'socket closed',
      'read ended',
      'database',
      'directory',
    ])
  })

  test('a gate released before its wait, or twice, still opens once', async () => {
    const { scope, teardown } = scopeUnderTest()
    const gate = scope.gate()
    gate.release()
    gate.release()
    await gate.held
    let calls = 0
    scope.onRelease(() => (calls += 1))
    await teardown()
    assert.equal(calls, 1)
  })

  test('work that outlives its released gates and closed sockets fails teardown, after disposal', async () => {
    const { scope, teardown } = scopeUnderTest()
    let disposed = false
    scope.resource(() => (disposed = true))
    scope.start(new Promise(() => {}))
    await assert.rejects(teardown(), (error: AggregateError) => {
      assert.match(String((error.errors[0] as Error).message), /test_scope_unjoined/)
      return true
    })
    assert.equal(disposed, true)
  })

  test('work started as joined work settles, after the join saw nothing pending, is joined before disposal', async () => {
    const { scope, teardown } = scopeUnderTest()
    const order: string[] = []
    scope.resource(() => order.push('disposed'))
    const gate = scope.gate()
    // Several continuations after the first settles, as a close follows a late read.
    const first = scope.start(gate.held)
    void first
      .then(() => undefined)
      .then(() => undefined)
      .then(() => undefined)
      .then(() => undefined)
      .then(() => {
        order.push('second started')
        scope.start(
          new Promise((resolve) => setImmediate(resolve)).then(() => order.push('second ended')),
        )
      })
    await teardown()
    assert.deepEqual(order, ['second started', 'second ended', 'disposed'])
  })

  test('work a socket close starts, after a clean first join, is joined before disposal', async () => {
    const { scope, teardown } = scopeUnderTest()
    const order: string[] = []
    scope.resource(() => order.push('disposed'))
    // Nothing is pending when the sockets close; closing this one starts work, as a guest's
    // connection ending starts its cleanup.
    scope.socket({
      destroy: () => {
        order.push('closed')
        scope.start(new Promise((resolve) => setImmediate(resolve)).then(() => order.push('ended')))
      },
    })
    await teardown()
    assert.deepEqual(order, ['closed', 'ended', 'disposed'])
  })
})
