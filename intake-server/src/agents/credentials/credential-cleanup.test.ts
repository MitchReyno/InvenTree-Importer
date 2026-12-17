import { assert } from '@invimport/test-kit/assert'
import { describe, test, vi } from 'vitest'
import { setImmediate } from 'node:timers/promises'
import { systemClock } from '#/time/clock.ts'
import { useClock } from '#test/support/clocks.ts'
import { scheduleCleanup } from './credential-cleanup.service.ts'

describe('credential-cleanup', () => {
  test('a reconnect during a long pass queues one follow-up without overlap', async (t) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: 0 })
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
    vi.advanceTimersByTime(61000)
    scheduler.request()
    scheduler.request()
    assert.strictEqual(runs, 1)
    finish()
    await setImmediate()
    assert.strictEqual(runs, 2)
    await scheduler.close()
  })

  test('startup, reconnect and periodic requests share one rate limit and stop on close', async (t) => {
    vi.useFakeTimers({
      toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'],
      now: 0,
    })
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
    vi.advanceTimersByTime(59999)
    assert.deepEqual(times, [0])
    vi.advanceTimersByTime(1)
    await setImmediate()
    assert.deepEqual(times, [0, 60000])
    vi.advanceTimersByTime(540000)
    await setImmediate()
    assert.deepEqual(times, [0, 60000, 600000])
    scheduler.request()
    await scheduler.close()
    vi.advanceTimersByTime(1200000)
    scheduler.request()
    assert.strictEqual(times.length, 3)
  })
})
