import { manualClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, expect, test, type TestContext } from 'vitest'
import { EventEmitter } from 'node:events'
import { createServer, type AddressInfo, type Socket } from 'node:net'
import type { PoolClient } from 'pg'
import { testCleanup } from '@invimport/test-kit'
import { sweepRawOutput } from './storage.service.ts'

useSystemClock()

describe('raw-output-storage.raw-output-recovery', () => {
  const lockTimeout = Object.assign(new Error('canceling statement due to lock timeout'), {
    code: '55P03',
  })

  /** A connection whose delete `remove` answers and whose rollback `rollback` answers. */
  function lent(remove: () => Promise<unknown>, rollback: () => Promise<unknown>) {
    const sent: string[] = []
    const released: unknown[] = []
    const client = Object.assign(new EventEmitter(), {
      query: (text: string) => {
        sent.push(text.trim().split(' ')[0]!)
        if (text.includes('DELETE')) {
          return remove()
        }
        return text === 'ROLLBACK' ? rollback() : Promise.resolve({ rows: [], rowCount: 0 })
      },
      release: (broken?: unknown) => {
        released.push(broken)
      },
    })
    const pool = { connect: async () => client as unknown as PoolClient, options: {} }
    return { client, pool, sent, released }
  }

  const answered = () => Promise.resolve({ rows: [] })
  const never = () => new Promise<never>(() => undefined)

  function onManualClock(t: TestContext) {
    const manual = manualClock()
    useClock(t, manual.clock)
    return manual
  }

  /** Lets every callback already due run; no manual timer fires. */
  async function settle() {
    for (let turn = 0; turn < 5; turn += 1) {
      await new Promise((resolve) => setImmediate(resolve))
    }
  }

  test('a lock timeout is rolled back and the connection given back healthy', async (t) => {
    const manual = onManualClock(t)
    const { pool, sent, released } = lent(() => Promise.reject(lockTimeout), answered)
    await expect(sweepRawOutput(pool, new AbortController().signal)).rejects.toBe(lockTimeout)
    assert.deepEqual(sent, ['BEGIN', 'SELECT', 'DELETE', 'ROLLBACK'])
    assert.deepEqual(released, [undefined])
    assert.deepEqual(manual.pendingTimers(), [])
  })

  test('a connection that refuses the rollback is not reused', async (t) => {
    onManualClock(t)
    const { pool, released } = lent(
      () => Promise.reject(lockTimeout),
      () => Promise.reject(new Error('Client was closed and is not queryable')),
    )
    await expect(sweepRawOutput(pool, new AbortController().signal)).rejects.toBe(lockTimeout)
    assert.deepEqual(released, [lockTimeout])
  })

  test('a cut statement that never ends loses the connection once the recovery wait is spent', async (t) => {
    const manual = onManualClock(t)
    const { pool, sent, released } = lent(never, answered)
    const sweep = sweepRawOutput(pool, new AbortController().signal, { batchDeadlineMs: 300 })
    sweep.catch(() => undefined)
    await settle()
    manual.advance(300)
    await settle()
    assert.deepEqual(released, [])
    manual.advance(10_000)
    await expect(sweep).rejects.toThrow('raw_output_store_deadline')
    assert.ok(!sent.includes('ROLLBACK'))
    assert.strictEqual(released.length, 1)
    assert.ok(released[0] instanceof Error)
    assert.deepEqual(manual.pendingTimers(), [])
  })

  /** A cut delete that ends by itself while its cancel request is still at the server. */
  async function cutWithRequestPending(t: TestContext) {
    const manual = onManualClock(t)
    const peer = createServer()
    const sockets: Socket[] = []
    const requested = new Promise<Socket>((resolve) => {
      peer.on('connection', (socket) => {
        sockets.push(socket)
        socket.once('data', () => resolve(socket))
      })
    })
    await new Promise<void>((resolve) => peer.listen(0, '127.0.0.1', resolve))
    testCleanup(t).after(async () => {
      sockets.forEach((socket) => socket.destroy())
      await new Promise((resolve) => peer.close(resolve))
    })

    let endStatement: (error: Error) => void = () => undefined
    const { client, pool, sent, released } = lent(
      () => new Promise((_, reject) => (endStatement = reject)),
      answered,
    )
    Object.assign(client, { _activeQuery: {}, processID: 1, secretKey: 2 })
    Object.assign(pool.options, { host: '127.0.0.1', port: (peer.address() as AddressInfo).port })
    const sweep = sweepRawOutput(pool, new AbortController().signal, { batchDeadlineMs: 300 })
    sweep.catch(() => undefined)
    await settle()
    manual.advance(300)
    const request = await requested
    endStatement(lockTimeout)
    await settle()
    return { manual, request, sweep, sent, released }
  }

  test('nothing more is sent until a cancel request that raced its statement is spent', async (t) => {
    const { request, sweep, sent, released } = await cutWithRequestPending(t)
    assert.ok(!sent.includes('ROLLBACK'))
    request.end()
    await expect(sweep).rejects.toThrow('raw_output_store_deadline')
    assert.strictEqual(sent.at(-1), 'ROLLBACK')
    assert.deepEqual(released, [undefined])
  })

  test('a connection whose cancel request the server never took is not reused', async (t) => {
    const { manual, sweep, sent, released } = await cutWithRequestPending(t)
    // The request's own limit closes its socket, but it may still reach the backend.
    manual.advance(5_000)
    await expect(sweep).rejects.toThrow('raw_output_store_deadline')
    assert.ok(!sent.includes('ROLLBACK'))
    assert.strictEqual(released.length, 1)
    assert.ok(released[0] instanceof Error)
  })

  test('shutdown ends a recovery in progress', async (t) => {
    const manual = onManualClock(t)
    const { pool, sent, released } = lent(() => Promise.reject(lockTimeout), never)
    const shutdown = new AbortController()
    const sweep = sweepRawOutput(pool, shutdown.signal)
    await settle()
    assert.strictEqual(sent.at(-1), 'ROLLBACK')
    assert.deepEqual(released, [])
    shutdown.abort()
    assert.strictEqual(await sweep, 0)
    assert.deepEqual(released, [lockTimeout])
    assert.deepEqual(manual.pendingTimers(), [])
  })

  test('a socket that fails during the recovery loses the connection', async (t) => {
    onManualClock(t)
    const { client, pool, released } = lent(
      () => Promise.reject(lockTimeout),
      () => {
        client.emit('error', new Error('connection reset'))
        return answered()
      },
    )
    await expect(sweepRawOutput(pool, new AbortController().signal)).rejects.toBe(lockTimeout)
    assert.deepEqual(released, [lockTimeout])
  })
})
