import { assert, describe, expect, test } from 'vitest'
import { useClock } from '#test/support/clocks.ts'
import { instantClock } from '#test/support/qualification-world.ts'
import { clock } from '#/time/clock.ts'
import { until } from './wait.ts'

describe('wait', () => {
  test('it reads again until the value is ready', async (t) => {
    useClock(t, instantClock())
    let reads = 0
    const value = await until(
      'three',
      async () => (reads += 1),
      (n) => n === 3,
      { everyMs: 10 },
    )
    assert.deepEqual([value, clock.now()], [3, 20])
  })

  test('it stops at its deadline and says what it last read', async (t) => {
    useClock(t, instantClock())
    const waiting = until(
      'the end',
      async () => ({ state: 'queued' }),
      () => false,
      { forMs: 1000 },
    )
    await expect(waiting).rejects.toThrow('the end never happened: {"state":"queued"}')
    assert.strictEqual(clock.now(), 1000)
  })
})
