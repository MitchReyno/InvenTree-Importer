import { assert, afterAll, beforeAll, describe, expect, test } from 'vitest'
import type { PoolClient } from 'pg'
import { useSystemClock } from '#test/support/clocks.ts'
import { isolatedDatabase } from '#test/support/database.ts'
import { allAnswered, cancelRunningStatement, transaction } from './database.ts'

useSystemClock()

/** What the client has written to its socket so far. */
const bytesSent = (client: PoolClient) =>
  (client as unknown as { connection: { stream: { bytesWritten: number } } }).connection.stream
    .bytesWritten

const turn = () => new Promise((resolve) => setImmediate(resolve))

describe('statements issued together on one connection', () => {
  let db: Awaited<ReturnType<typeof isolatedDatabase>>
  beforeAll(async () => {
    db = await isolatedDatabase({ migrate: false })
  })
  afterAll(() => db.dispose())

  test('are sent without waiting for the first answer, and answered in order', async () => {
    const client = await db.pool.connect()
    try {
      const order: number[] = []
      const asked = (n: number, text: string) =>
        client.query<{ n: number }>(text, [n]).then(({ rows }) => {
          order.push(n)
          return rows[0]!.n
        })
      const first = asked(1, 'SELECT $1::int AS n, pg_sleep(0.3)')
      await turn()
      const afterFirst = bytesSent(client)
      const second = asked(2, 'SELECT $1::int AS n')
      await turn()

      assert.isAbove(bytesSent(client), afterFirst)
      assert.deepEqual(order, [])
      assert.deepEqual(await allAnswered([first, second]), [1, 2])
      assert.deepEqual(order, [1, 2])
    } finally {
      client.release()
    }
  })

  test('report the first failure, once none is still running, and leave the pool usable', async () => {
    let late = false
    await expect(
      transaction(db.pool, (client) =>
        allAnswered([
          client.query('SELECT 1'),
          client.query('SELECT 1/0'),
          client.query('SELECT 2').catch((error: unknown) => {
            late = true
            throw error
          }),
        ]),
      ),
    ).rejects.toMatchObject({ code: '22012' })
    assert.isTrue(late)

    const { rows } = await db.pool.query<{ n: number }>('SELECT 3 AS n')
    assert.deepEqual(rows, [{ n: 3 }])
  })

  test('report the cause, not what a read listed earlier met once the transaction had aborted', async () => {
    await expect(
      transaction(db.pool, (client) => {
        const twoSteps = client.query('SELECT 1').then(() => client.query('SELECT 2'))
        return allAnswered([twoSteps, client.query('SELECT 1/0')])
      }),
    ).rejects.toMatchObject({ code: '22012' })
  })

  test('name the cause even when a later statement’s failure is heard first', async () => {
    const aborted = Object.assign(new Error('aborted'), { code: '25P02' })
    const cause = Object.assign(new Error('timed out'), { code: '57014' })
    const heardLater = Promise.resolve().then(() => Promise.reject(cause))

    await expect(allAnswered([Promise.reject(aborted), heardLater])).rejects.toBe(cause)
    await expect(allAnswered([Promise.reject(aborted)])).rejects.toBe(aborted)
  })

  test('closing between two answers drops the connection too', async () => {
    const client = await db.pool.connect()
    client.on('error', () => undefined)
    const started = performance.now()
    const slow: Promise<unknown>[] = []
    const failed = client.query('SELECT 1/0').catch(() => client.release(true))
    slow.push(client.query('SELECT pg_sleep(4)').catch((error: unknown) => error))
    await failed
    await Promise.all(slow)
    assert.isBelow(performance.now() - started, 2_000)
  })

  test('wait for a read that fails before its statement is answered', async () => {
    const damaged = Object.assign(new Error('damaged'), { code: 'damaged' })
    const client = await db.pool.connect()
    try {
      let answered = false
      const slow = client.query('SELECT pg_sleep(0.1)').then(() => {
        answered = true
      })
      await expect(allAnswered([Promise.reject(damaged), slow])).rejects.toBe(damaged)
      assert.isTrue(answered)
    } finally {
      client.release()
    }
  })

  test('a cancel that arrives in time leaves the next one to answer, and pg gives no warning of it', async () => {
    const warnings: Error[] = []
    const warned = (warning: Error) => warnings.push(warning)
    process.on('warning', warned)
    const client = await db.pool.connect()
    try {
      const sleeping = client.query('SELECT pg_sleep(4)')
      const next = client.query<{ n: number }>('SELECT 5 AS n')
      const stopped = expect(sleeping).rejects.toMatchObject({ code: '57014' })
      await turn()
      const settled = new Promise<boolean>((resolve) => {
        assert.isTrue(cancelRunningStatement(db.pool, client, undefined, resolve))
      })
      await stopped
      assert.isTrue(await settled)
      assert.deepEqual((await next).rows, [{ n: 5 }])
      await turn()
      assert.deepEqual(warnings, [])
    } finally {
      process.off('warning', warned)
      client.release()
    }
  })

  test('closing the connection drops them at once rather than waiting for their answers', async () => {
    const client = await db.pool.connect()
    client.on('error', () => undefined)
    const started = performance.now()
    // TODO(#2016): this session can outlast the drop of the file's database on a slow runner.
    const running = client.query('SELECT pg_sleep(4)')
    const queued = client.query('SELECT 1')
    const dropped = Promise.allSettled([running, queued])
    await turn()
    client.release(true)

    assert.deepEqual(
      (await dropped).map(({ status }) => status),
      ['rejected', 'rejected'],
    )
    assert.isBelow(performance.now() - started, 2_000)
  })
})
