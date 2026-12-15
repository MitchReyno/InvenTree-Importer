import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { systemClock } from '#/time/clock.ts'
import { useClock } from '#test/support/clocks.ts'
import { scheduleCleanup } from './credential-cleanup.service.ts'

describe('credential-cleanup', () => {
  test('a reconnect during a long pass queues one follow-up without overlap', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 })
    useClock(t, { ...systemClock, now: Date.now })
    let finish!: () => void
    const first = new Promise<void>((resolve) => {
      finish = resolve
    })
    let runs = 0
    const scheduler = scheduleCleanup(
      async () => {
        runs++
        if (runs === 1) {
          await first
        }
      },
      (error) => {
        throw error
      },
    )
    t.mock.timers.tick(61000)
    scheduler.request()
    scheduler.request()
    assert.equal(runs, 1)
    finish()
    await setImmediate()
    assert.equal(runs, 2)
    await scheduler.close()
  })

  test('startup, reconnect and periodic requests share one rate limit and stop on close', async (t) => {
    t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: 0 })
    useClock(t, { ...systemClock, now: Date.now })
    const times: number[] = []
    const scheduler = scheduleCleanup(
      async () => {
        times.push(Date.now())
      },
      (error) => {
        throw error
      },
    )
    await setImmediate()
    assert.deepEqual(times, [0])
    scheduler.request()
    scheduler.request()
    t.mock.timers.tick(59999)
    assert.deepEqual(times, [0])
    t.mock.timers.tick(1)
    await setImmediate()
    assert.deepEqual(times, [0, 60000])
    t.mock.timers.tick(540000)
    await setImmediate()
    assert.deepEqual(times, [0, 60000, 600000])
    scheduler.request()
    await scheduler.close()
    t.mock.timers.tick(1200000)
    scheduler.request()
    assert.equal(times.length, 3)
  })
})
