import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import { once } from 'node:events'
import WebSocket from 'ws'
import { LIVE_PROTOCOL } from '@invimport/contracts'
import { freePort } from '@invimport/test-kit/io'
import { captureProcess } from '#test/support/capture-process.ts'
import {
  LIVE_PROJECTION_APPLICATION,
  PROJECTION_DEADLINE_MS,
} from '#/live/projection-gate.service.ts'

useSystemClock()

describe('live-bounds-process', () => {
  /** Opens a socket and subscribes to every batch; resolves once the subscription is sent. */
  async function subscribe(origin: string, csrfToken: string) {
    const socket = new WebSocket(origin.replace('http:', 'ws:') + '/api/v1/live', {
      headers: { origin },
      handshakeTimeout: 5000,
    })
    const closed = new Promise<{ code: number; reason: string; at: number }>((resolve) => {
      socket.on('close', (code, reason) =>
        resolve({ code, reason: reason.toString(), at: Date.now() }),
      )
    })
    socket.on('error', () => undefined)
    await once(socket, 'open', { signal: AbortSignal.timeout(5000) })
    socket.send(
      JSON.stringify({
        type: 'subscribe',
        protocol: LIVE_PROTOCOL,
        csrf_token: csrfToken,
        cursors: [],
      }),
    )
    return { socket, closed, subscribedAt: Date.now() }
  }

  /** A GET that must be answered promptly, as a fallback read is. */
  async function promptly(url: string) {
    const started = Date.now()
    const response = await fetch(url, { signal: AbortSignal.timeout(2500) })
    await response.arrayBuffer()
    return { status: response.status, elapsed: Date.now() - started }
  }

  test('stalled projections under the web role connection budget leave HTTP and health reads a connection', async () => {
    const h = await captureProcess(await freePort())
    const lock = await h.db.pool.connect()
    const roleName = h.role
    try {
      const { csrf_token } = await h.start()
      await lock.query('BEGIN')
      await lock.query('LOCK TABLE public.capture_batch IN ACCESS EXCLUSIVE MODE')

      // One subscription stays open; its pass takes the projection pool's only connection.
      const held = await subscribe(h.origin, csrf_token)
      // Repeated early closes queue passes behind it and leave before they reach the pool.
      for (let round = 0; round < 6; round++) {
        const early = await subscribe(h.origin, csrf_token)
        early.socket.terminate()
        await early.closed
      }
      // Several stalled reconnects at once, still queued while the projection pool is full.
      const queued = await Promise.all([0, 1, 2].map(() => subscribe(h.origin, csrf_token)))

      const readiness = await promptly(`${h.origin}/api/v1/readiness`)
      assert.strictEqual(readiness.status, 200)
      assert.ok(readiness.elapsed < 1000, `readiness took ${readiness.elapsed} ms`)
      const health = await promptly(`${h.origin}/api/v1/connection-status`)
      assert.strictEqual(health.status, 200)
      assert.ok(health.elapsed < 1000, `health took ${health.elapsed} ms`)

      // Only the held pass reached PostgreSQL; abandoned and queued passes started no transaction.
      const waiting = await h.db.pool.query<{ count: string }>(
        `SELECT count(*) FROM pg_stat_activity
        WHERE usename=$1 AND application_name=$2 AND state='active' AND query ILIKE '%capture_batch%'`,
        [roleName, LIVE_PROJECTION_APPLICATION],
      )
      assert.strictEqual(Number(waiting.rows[0].count), 1)

      const closed = await held.closed
      assert.strictEqual(closed.code, 1012)
      const elapsed = closed.at - held.subscribedAt
      assert.ok(
        elapsed >= PROJECTION_DEADLINE_MS - 250 && elapsed < PROJECTION_DEADLINE_MS + 2000,
        `closed after ${elapsed} ms`,
      )
      for (const peer of queued) {
        peer.socket.terminate()
      }
      // The cancelled statement no longer holds or waits on PostgreSQL.
      const deadline = Date.now() + 2000
      let lingering: { state: string; wait_event: string | null; query: string; age_ms: number }[] =
        []
      while (Date.now() < deadline) {
        const rows = await h.db.pool.query<(typeof lingering)[number]>(
          `SELECT state, wait_event, left(query, 120) AS query,
            (extract(epoch FROM clock_timestamp() - query_start) * 1000)::int AS age_ms
          FROM pg_stat_activity
          WHERE usename=$1 AND application_name=$2 AND state<>'idle' AND query ILIKE '%capture_batch%'`,
          [roleName, LIVE_PROJECTION_APPLICATION],
        )
        lingering = rows.rows
        if (lingering.length === 0) {
          break
        }
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      assert.deepEqual(lingering, [])
      const after = await promptly(`${h.origin}/api/v1/readiness`)
      assert.strictEqual(after.status, 200)
    } finally {
      await lock.query('ROLLBACK').catch(() => undefined)
      lock.release()
      await h.dispose()
    }
  })
})
