import { assert, describe, expect, test } from 'vitest'
import { manualClock, useClock } from '#test/support/clocks.ts'
import { BoundedBodyError, readBoundedBody } from './bounded-body.ts'

/** A body sending `chunks`, then staying open or closing, that records its cancellation. */
function body(
  chunks: Uint8Array[],
  {
    close = true,
    error,
    cancelling,
  }: { close?: boolean; error?: Error; cancelling?: () => Promise<void> } = {},
) {
  const state = { cancelled: false }
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk)
      }
      if (close) {
        controller.close()
      }
    },
    pull(controller) {
      if (error) {
        controller.error(error)
      }
    },
    cancel() {
      state.cancelled = true
      return cancelling?.()
    },
  })
  return { stream, state }
}

const bytes = (text: string) => new TextEncoder().encode(text)

describe('bounded-body', () => {
  test('chunks join in order, up to exactly the limit, and leave no timer', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    const { stream, state } = body([bytes('ab'), bytes(''), bytes('cde')])

    assert.strictEqual((await readBoundedBody(stream, 5, 1000)).toString(), 'abcde')
    assert.isFalse(state.cancelled)
    assert.isFalse(stream.locked)
    assert.deepEqual(manual.pendingTimers(), [])
  })

  test('an empty body is empty bytes', async (t) => {
    useClock(t, manualClock().clock)

    assert.strictEqual((await readBoundedBody(body([]).stream, 0, 1000)).length, 0)
  })

  test('one byte over the limit is refused and the rest is cancelled', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    const { stream, state } = body([bytes('abc'), bytes('def')], { close: false })

    await expect(readBoundedBody(stream, 5, 1000)).rejects.toMatchObject({
      code: 'bounded_body_too_large',
      reason: 'too_large',
    })
    assert.isTrue(state.cancelled)
    assert.isFalse(stream.locked)
    assert.deepEqual(manual.pendingTimers(), [])
  })

  test('a body still open at the deadline is a timeout, whatever arrived', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    const { stream, state } = body([bytes('abc')], { close: false })
    const reading = readBoundedBody(stream, 100, 1000)
    manual.advance(999)
    assert.isFalse(state.cancelled)
    manual.advance(1)

    const failure = await reading.catch((error: unknown) => error)
    assert.instanceOf(failure, BoundedBodyError)
    assert.strictEqual(failure.reason, 'timeout')
    assert.isTrue(state.cancelled)
  })

  test('a cancel that fails or never settles neither hides nor delays why', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    for (const cancelling of [
      () => Promise.reject(new Error('cancel')),
      () => new Promise<void>(() => {}),
    ]) {
      const large = body([bytes('abc')], { close: false, cancelling })
      const slow = body([bytes('abc')], { close: false, cancelling })

      await expect(readBoundedBody(large.stream, 2, 1000)).rejects.toMatchObject({
        reason: 'too_large',
      })
      const reading = readBoundedBody(slow.stream, 100, 1000)
      manual.advance(1000)
      await expect(reading).rejects.toMatchObject({ reason: 'timeout' })
      assert.deepEqual([large.stream.locked, slow.stream.locked], [false, false])
    }
  })

  test('a body that breaks keeps its own error', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    const broken = new Error('socket')
    const { stream } = body([bytes('a')], { close: false, error: broken })

    await expect(readBoundedBody(stream, 100, 1000)).rejects.toBe(broken)
    assert.isFalse(stream.locked)
    assert.deepEqual(manual.pendingTimers(), [])
  })
})
