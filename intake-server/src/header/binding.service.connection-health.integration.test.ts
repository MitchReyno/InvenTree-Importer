import { manualClock, useClock, useSystemClock, withClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { setTimeout as delay } from 'node:timers/promises'
import { database } from '#/db/database.ts'
import { captureLogs } from '#test/support/logs.ts'
import {
  requireHeaderContext,
  scopedConnectionStatus,
  targetHealthReport,
} from '#/header/binding.service.ts'
import { isolatedDatabase, seedAuthority } from '#test/support/database.ts'

useSystemClock()

describe('connection-health', () => {
  test('the scheduler recovers without a browser and scoped snapshots survive a saturated ordinary pool', async () => {
    const manual = manualClock(1_700_000_000_000)
    await withClock(manual.clock, async () => {
      const db = await isolatedDatabase()
      const health = database(db.url, 1)
      const ordinary = database(db.url, 3)
      const identity = await seedAuthority(db.pool)
      const held = await Promise.all(Array.from({ length: 3 }, () => ordinary.pool.connect()))
      let reachable = false
      let probes = 0
      const status = scopedConnectionStatus(
        health.pool,
        {
          actorId: identity.actor,
          targetId: identity.target,
          targetContextId: identity.context,
        },
        'https://inventory.example.invalid',
        async () => {
          probes += 1
          if (!reachable) {
            throw new Error('synthetic offline')
          }
          return Response.json({})
        },
      )
      try {
        const binding = {
          actorId: identity.actor,
          targetId: identity.target,
          targetContextId: identity.context,
        }
        const blockedAt = performance.now()
        await expect(requireHeaderContext(ordinary.pool, binding)).rejects.toThrow(/timeout/i)
        process.stdout.write(
          `ordinary pool checkout under saturation: ${Math.round(performance.now() - blockedAt)} ms\n`,
        )
        status.start()
        manual.advance(0)
        const start = performance.now()
        while (probes === 0 && performance.now() - start < 2000) {
          await delay(20)
        }
        assert.strictEqual(probes, 1, 'startup probes without a browser request')
        const readAt = performance.now()
        const snapshots = await Promise.all(Array.from({ length: 8 }, () => status()))
        process.stdout.write(
          `eight scoped snapshots: ${Math.round(performance.now() - readAt)} ms\n`,
        )
        assert.ok(snapshots.every((snapshot) => snapshot.target.state === 'unavailable'))
        assert.strictEqual(probes, 1)
        reachable = true
        manual.advance(30_000)
        const deadline = performance.now() + 2000
        while (performance.now() < deadline && probes < 2) {
          await delay(20)
        }
        assert.strictEqual((await status()).target.state, 'reachable')
        assert.strictEqual(probes, 2)
      } finally {
        status.stop()
        for (const client of held) {
          client.release()
        }
        await Promise.all([health.close(), ordinary.close()])
        await db.dispose()
      }
    })
  })

  test('stopping during the scope fence prevents a late outgoing check', async () => {
    const db = await isolatedDatabase()
    const identity = await seedAuthority(db.pool)
    const health = database(db.url, 1)
    const held = await health.pool.connect()
    let probes = 0
    const status = scopedConnectionStatus(
      health.pool,
      {
        actorId: identity.actor,
        targetId: identity.target,
        targetContextId: identity.context,
      },
      'https://inventory.example.invalid',
      async () => {
        probes += 1
        return Response.json({})
      },
    )
    try {
      const pending = status.check()
      status.stop()
      held.release()
      assert.strictEqual((await pending).target.state, 'unknown')
      assert.strictEqual(probes, 0)
    } finally {
      await health.close()
      await db.dispose()
    }
  })

  test('manual recovery restores the healthy cadence and a cached check cannot postpone it', async (t) => {
    const db = await isolatedDatabase()
    const identity = await seedAuthority(db.pool)
    let reachable = false
    let probes = 0
    let finished!: () => void
    const first = new Promise<void>((resolve) => {
      finished = resolve
    })
    const status = scopedConnectionStatus(
      db.pool,
      {
        actorId: identity.actor,
        targetId: identity.target,
        targetContextId: identity.context,
      },
      'https://inventory.example.invalid',
      async () => {
        probes += 1
        if (!reachable) throw new Error('synthetic offline')
        return Response.json({})
      },
      undefined,
      undefined,
      () => finished(),
    )
    const manual = manualClock(1_700_000_000_000)
    useClock(t, manual.clock)
    try {
      status.start()
      manual.advance(0)
      await first
      reachable = true
      manual.advance(1000)
      assert.strictEqual((await status.check()).target.state, 'reachable')
      manual.advance(3500)
      assert.strictEqual((await status.check()).target.state, 'reachable')
      assert.strictEqual(probes, 2)
      manual.advance(26_499)
      await status()
      assert.strictEqual(probes, 2)
      const next = new Promise<void>((resolve) => {
        finished = resolve
      })
      manual.advance(1)
      await next
      assert.strictEqual(probes, 3)
    } finally {
      status.stop()
      await db.dispose()
    }
  })

  test('a failing scope read reaches the health log with its cause, and the next good poll recovers it', async (t) => {
    const db = await isolatedDatabase()
    const identity = await seedAuthority(db.pool)
    const health = database(db.url, 1)
    let down = true
    // Fails only the scope read's query, as a dropped database connection would.
    const pool = new Proxy(health.pool, {
      get(target, property, receiver) {
        if (property === 'query' && down) {
          return () => Promise.reject(new Error('scope database unreachable'))
        }
        const value = Reflect.get(target, property, receiver) as unknown
        return typeof value === 'function' ? (value as Function).bind(target) : value
      },
    })
    const log = captureLogs(t)
    const status = scopedConnectionStatus(
      pool,
      { actorId: identity.actor, targetId: identity.target, targetContextId: identity.context },
      'https://inventory.example.invalid',
      async () => Response.json({}),
      undefined,
      undefined,
      targetHealthReport(),
    )
    const scopeEvents = () =>
      log.records.filter((record) => String(record.event).startsWith('target_health_scope'))
    const waitFor = async (count: number) => {
      const deadline = performance.now() + 10_000
      while (log.records.filter((record) => record.event === 'target_health').length < count) {
        assert.ok(performance.now() < deadline, `no health poll ${count} within 10 s`)
        await delay(20)
      }
    }
    const manual = manualClock(1_700_000_000_000)
    useClock(t, manual.clock)
    testCleanup(t).after(async () => {
      status.stop()
      await health.close()
      await db.dispose()
    })
    status.start()
    manual.advance(0)
    await waitFor(1)
    assert.deepEqual(
      scopeEvents().map((record) => record.event),
      ['target_health_scope_failed'],
    )
    assert.match(JSON.stringify(scopeEvents()[0]!.error), /scope database unreachable/)
    down = false
    manual.advance(30_000)
    await waitFor(2)
    assert.deepEqual(
      scopeEvents().map((record) => record.event),
      ['target_health_scope_failed', 'target_health_scope_recovered'],
    )
    assert.strictEqual(log.records.at(-1)!.outcome, 'reachable')
  })
})
