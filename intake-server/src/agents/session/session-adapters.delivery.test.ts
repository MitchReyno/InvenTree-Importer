import { deferred } from '@invimport/test-kit'
import { assert, describe, test, vi } from 'vitest'
import { manualClock, useClock } from '#test/support/clocks.ts'
import { deliveryLoop } from './session-adapters.ts'

describe('putting messages into a running turn', () => {
  /** A turn with these messages waiting, and what its loop did with them. */
  function turn(...waiting: string[]) {
    const items = waiting.map((text, index) => ({ text, seq: BigInt(index + 1) }))
    const delivered: bigint[] = []

    return {
      delivered,
      nextDelivery: async () => items.shift(),
      onDelivered: (seq: bigint) => {
        delivered.push(seq)
      },
    }
  }

  const unexpected = (error: unknown) => {
    throw error
  }

  test('only a message the CLI accepted counts as delivered', async (t) => {
    useClock(t, manualClock().clock)
    const running = turn('first', 'refused', 'third')
    const taken = deferred<void>()
    const stop = deliveryLoop(
      running,
      async (text) => {
        if (text === 'third') {
          taken.resolve()
        }

        return text !== 'refused'
      },
      new AbortController().signal,
      unexpected,
    )
    await taken.promise
    await Promise.resolve()
    await stop()
    assert.deepEqual(running.delivered, [1n, 3n])
  })

  test('a message that comes later is found at the next look', async (t) => {
    const time = manualClock()
    useClock(t, time.clock)
    const running = turn()
    const arrived: { text: string; seq: bigint }[] = []
    const taken = deferred<string>()
    const stop = deliveryLoop(
      { ...running, nextDelivery: async () => arrived.shift() },
      async (text) => {
        taken.resolve(text)

        return true
      },
      new AbortController().signal,
      unexpected,
    )
    await vi.waitFor(() => assert.lengthOf(time.pendingTimers(), 1))
    arrived.push({ text: 'later', seq: 9n })
    time.advance(500)
    assert.strictEqual(await taken.promise, 'later')
    await stop()
    assert.deepEqual(running.delivered, [9n])
  })

  test('a message still unanswered when the turn ends isn’t counted', async (t) => {
    useClock(t, manualClock().clock)
    const running = turn('first', 'second')
    const asked = deferred<void>()
    const stop = deliveryLoop(
      running,
      () => {
        asked.resolve()

        return new Promise<boolean>(() => {})
      },
      new AbortController().signal,
      unexpected,
    )
    await asked.promise
    await stop()
    assert.isEmpty(running.delivered)
    assert.strictEqual((await running.nextDelivery())?.text, 'second')
  })

  test('nothing is taken once the turn is cancelled or its provider has finished', async (t) => {
    useClock(t, manualClock().clock)
    const accept = async () => true
    const cancelled = turn('first')
    await deliveryLoop(cancelled, accept, AbortSignal.abort(), unexpected)()
    const finished = turn('first')
    const live = new AbortController().signal
    await deliveryLoop(finished, accept, live, unexpected, () => true)()
    assert.isEmpty([...cancelled.delivered, ...finished.delivered])
    assert.strictEqual((await cancelled.nextDelivery())?.text, 'first')
    assert.strictEqual((await finished.nextDelivery())?.text, 'first')
  })

  test('a failed read is handed over at once', async (t) => {
    useClock(t, manualClock().clock)
    const failed = deferred<unknown>()
    const lost = new Error('lost')
    const stop = deliveryLoop(
      { ...turn(), nextDelivery: async () => Promise.reject(lost) },
      async () => true,
      new AbortController().signal,
      failed.resolve,
    )
    assert.strictEqual(await failed.promise, lost)
    await stop()
  })
})
