import { manualClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { EventEmitter } from 'node:events'
import type { Pool, PoolClient } from 'pg'
import { deferred } from '@invimport/test-kit'
import {
  CANCEL_SETTLE_MS,
  ProjectionAborted,
  projectionGate,
} from '#/live/projection-gate.service.ts'

useSystemClock()

describe('projection-gate', () => {
  /** A pool of fake clients that records statements and releases; `hold` stalls a statement. */
  function fakePool(max: number) {
    const statements: string[] = []
    const releases: boolean[] = []
    let connects = 0
    let connectGate: Promise<void> = Promise.resolve()
    let hold: ((text: string) => Promise<void> | undefined) | undefined
    const pool = {
      options: { max },
      async connect() {
        connects++
        await connectGate
        const client = Object.assign(new EventEmitter(), {
          async query(text: string) {
            statements.push(text)
            await hold?.(text)
            return { rows: [], rowCount: 0 }
          },
          release(discard?: boolean) {
            releases.push(discard === true)
          },
        })
        return client as unknown as PoolClient
      },
    }
    return {
      pool: pool as unknown as Pool,
      statements,
      releases,
      connects: () => connects,
      holdConnect(until: Promise<void>) {
        connectGate = until
      },
      holdStatements(stall: typeof hold) {
        hold = stall
      },
    }
  }

  test('passes beyond the pool size wait in the gate, and one whose socket closes leaves the queue', async () => {
    const fake = fakePool(1)
    const first = deferred()
    const gate = projectionGate(fake.pool)
    const running = gate.pass(new AbortController().signal, () => first.promise)
    const queued = new AbortController()
    const waiting = gate.pass(queued.signal, async () => 'never')
    const third = gate.pass(new AbortController().signal, async () => 'third')
    assert.strictEqual(gate.waiting(), 2)
    await new Promise((resolve) => setImmediate(resolve))
    // Only the running pass has asked the pool for a connection.
    assert.strictEqual(fake.connects(), 1)
    queued.abort(new ProjectionAborted('closed'))
    await expect(waiting).rejects.toSatisfy(
      (value) => ((error) => error instanceof ProjectionAborted)(value) === true,
    )
    assert.strictEqual(gate.waiting(), 1)
    first.resolve()
    await running
    assert.strictEqual(await third, 'third')
    assert.strictEqual(fake.connects(), 2)
    assert.deepEqual(fake.releases, [false, false])
  })

  test('a checkout that completes after its pass was abandoned is released without a transaction', async () => {
    const fake = fakePool(1)
    const connected = deferred()
    fake.holdConnect(connected.promise)
    const gate = projectionGate(fake.pool)
    const pass = new AbortController()
    let worked = false
    const result = gate.pass(pass.signal, async () => {
      worked = true
    })
    await new Promise((resolve) => setImmediate(resolve))
    pass.abort(new ProjectionAborted('deadline'))
    connected.resolve()
    await expect(result).rejects.toSatisfy(
      (value) =>
        ((error) => error instanceof ProjectionAborted && error.reason === 'deadline')(value) ===
        true,
    )
    assert.strictEqual(worked, false)
    assert.deepEqual(fake.statements, [])
    assert.deepEqual(fake.releases, [false])
    // The gate's place was returned, so the next pass runs.
    fake.holdConnect(Promise.resolve())
    assert.strictEqual(await gate.pass(new AbortController().signal, async () => 'next'), 'next')
  })

  test('an aborted pass rolls back and returns its connection when cancellation settles', async () => {
    const fake = fakePool(1)
    const gate = projectionGate(fake.pool)
    const pass = new AbortController()
    const stalled = deferred()
    const result = gate.pass(pass.signal, async (client, signal) => {
      pass.abort(new ProjectionAborted('deadline'))
      // A cancelled statement fails promptly; the work stops at the signal.
      await Promise.race([stalled.promise, new Promise((resolve) => setImmediate(resolve))])
      signal.throwIfAborted()
      await client.query('SELECT never')
    })
    await expect(result).rejects.toSatisfy(
      (value) =>
        ((error) => error instanceof ProjectionAborted && error.reason === 'deadline')(value) ===
        true,
    )
    assert.deepEqual(fake.statements, ['BEGIN', 'ROLLBACK'])
    assert.deepEqual(fake.releases, [false])
  })

  test('a pass whose cancelled statement has not settled within the bound discards its connection', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    const fake = fakePool(1)
    const gate = projectionGate(fake.pool)
    const pass = new AbortController()
    const never = new Promise<void>(() => undefined)
    const stuckStarted = deferred()
    fake.holdStatements((text) => {
      if (text === 'SELECT stuck') {
        stuckStarted.resolve()
        return never
      }
      return undefined
    })
    let settled = false
    const result = gate.pass(pass.signal, async (client) => {
      await client.query('SELECT stuck')
    })
    void result.then(
      () => {
        settled = true
      },
      () => {
        settled = true
      },
    )
    await stuckStarted.promise
    pass.abort(new ProjectionAborted('deadline'))
    manual.advance(CANCEL_SETTLE_MS - 1)
    await new Promise((resolve) => setImmediate(resolve))
    assert.strictEqual(settled, false)
    manual.advance(1)
    await expect(result).rejects.toSatisfy((error) => error instanceof ProjectionAborted)
    assert.deepEqual(fake.statements, ['BEGIN', 'SELECT stuck'])
    assert.deepEqual(fake.releases, [true])
  })

  test('a failed pass rolls back and rethrows its own error', async () => {
    const fake = fakePool(1)
    const gate = projectionGate(fake.pool)
    await expect(
      gate.pass(new AbortController().signal, async () => {
        throw new Error('live_context_changed')
      }),
    ).rejects.toThrow(/live_context_changed/)
    assert.deepEqual(fake.statements, ['BEGIN', 'ROLLBACK'])
    assert.deepEqual(fake.releases, [false])
  })

  test('a pass whose running statement was cancelled discards its connection, however promptly it settles', async () => {
    const fake = fakePool(1)
    const gate = projectionGate(fake.pool, () => true)
    const pass = new AbortController()
    const result = gate.pass(pass.signal, async (_client, signal) => {
      pass.abort(new ProjectionAborted('deadline'))
      signal.throwIfAborted()
    })
    await expect(result).rejects.toSatisfy(
      (value) => ((error) => error instanceof ProjectionAborted)(value) === true,
    )
    // The cancel could still reach the next statement on that session, so it is never reused.
    assert.deepEqual(fake.statements, ['BEGIN'])
    assert.deepEqual(fake.releases, [true])
  })

  test('work that finishes after the abort commits nothing', async () => {
    const fake = fakePool(1)
    const gate = projectionGate(fake.pool, () => false)
    const pass = new AbortController()
    const result = gate.pass(pass.signal, async () => {
      pass.abort(new ProjectionAborted('deadline'))
      return 'late'
    })
    await expect(result).rejects.toSatisfy(
      (value) =>
        ((error) => error instanceof ProjectionAborted && error.reason === 'deadline')(value) ===
        true,
    )
    assert.deepEqual(fake.statements, ['BEGIN', 'ROLLBACK'])
    assert.deepEqual(fake.releases, [false])
  })

  test('a stalled BEGIN is bounded by the same budget and discards its connection', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    const fake = fakePool(1)
    const never = new Promise<void>(() => undefined)
    const beginStarted = deferred()
    fake.holdStatements((text) => {
      if (text === 'BEGIN') {
        beginStarted.resolve()
        return never
      }
      return undefined
    })
    const gate = projectionGate(fake.pool, () => true)
    const pass = new AbortController()
    let worked = false
    let settled = false
    const result = gate.pass(pass.signal, async () => {
      worked = true
    })
    void result.then(
      () => {
        settled = true
      },
      () => {
        settled = true
      },
    )
    await beginStarted.promise
    pass.abort(new ProjectionAborted('deadline'))
    manual.advance(CANCEL_SETTLE_MS - 1)
    await new Promise((resolve) => setImmediate(resolve))
    assert.strictEqual(settled, false)
    manual.advance(1)
    await expect(result).rejects.toSatisfy((error) => error instanceof ProjectionAborted)
    assert.strictEqual(worked, false)
    assert.deepEqual(fake.releases, [true])
  })

  test('cancellation and rollback share one budget from the abort', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    const fake = fakePool(1)
    const never = new Promise<void>(() => undefined)
    const rollbackStarted = deferred()
    fake.holdStatements((text) => {
      if (text === 'ROLLBACK') {
        rollbackStarted.resolve()
        return never
      }
      return undefined
    })
    const gate = projectionGate(fake.pool, () => false)
    const pass = new AbortController()
    const workStarted = deferred()
    const workFinish = deferred()
    let settled = false
    const result = gate.pass(pass.signal, async (_client, signal) => {
      pass.abort(new ProjectionAborted('deadline'))
      workStarted.resolve()
      // The work takes most of the budget to stop; the rollback gets only what is left.
      await workFinish.promise
      signal.throwIfAborted()
    })
    void result.then(
      () => {
        settled = true
      },
      () => {
        settled = true
      },
    )
    await workStarted.promise
    const workDuration = Math.floor(CANCEL_SETTLE_MS * 0.7)
    manual.advance(workDuration)
    workFinish.resolve()
    await rollbackStarted.promise
    manual.advance(CANCEL_SETTLE_MS - workDuration - 1)
    await new Promise((resolve) => setImmediate(resolve))
    assert.strictEqual(settled, false)
    manual.advance(1)
    await expect(result).rejects.toSatisfy((error) => error instanceof ProjectionAborted)
    assert.deepEqual(fake.statements, ['BEGIN', 'ROLLBACK'])
    assert.deepEqual(fake.releases, [true])
  })

  test('an abort during a failed pass’s rollback still discards the connection once it settles', async () => {
    const fake = fakePool(1)
    const rollback = deferred()
    fake.holdStatements((text) => (text === 'ROLLBACK' ? rollback.promise : undefined))
    const gate = projectionGate(fake.pool, () => true)
    const pass = new AbortController()
    const result = gate.pass(pass.signal, async () => {
      throw new Error('live_context_changed')
    })
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(fake.statements, ['BEGIN', 'ROLLBACK'])
    // The socket closes while the rollback runs; the rollback then succeeds.
    pass.abort(new ProjectionAborted('closed'))
    rollback.resolve()
    await expect(result).rejects.toThrow(/live_context_changed/)
    assert.deepEqual(fake.releases, [true])
  })
})
