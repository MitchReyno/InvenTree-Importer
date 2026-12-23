import { EventEmitter } from 'node:events'
import type { Worker } from 'node:worker_threads'
import { assert, describe, expect, test } from 'vitest'
import { manualClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import { claudeTokenReader } from './claude-token-reader.ts'

useSystemClock()

describe('claude-token-reader', () => {
  /** A stand-in worker that records what the reader did to it and lets the test drive it. */
  function fakeWorker() {
    const calls: string[] = []
    const worker = Object.assign(new EventEmitter(), {
      unref: () => calls.push(`unref after ${worker.listenerCount('message')} message listeners`),
      terminate: () => {
        calls.push('terminate')
        return Promise.resolve(1)
      },
    })
    return { worker, calls, spawn: () => worker as unknown as Worker }
  }

  test('a worker error after abandonment is discarded, not unhandled', async () => {
    const { worker, calls, spawn } = fakeWorker()
    await expect(claudeTokenReader('/unused', 'unused', spawn)(10)).rejects.toThrow(
      /claude_token_read_abandoned/,
    )
    // An 'error' event with no listener would throw here.
    worker.emit('error', new Error('late worker error'))
    worker.emit('exit', 1)
    assert.deepEqual(calls, [
      'unref after 1 message listeners',
      'terminate',
      'unref after 0 message listeners',
    ])
  })

  test('a discard cancels the read at once', async () => {
    const { calls, spawn } = fakeWorker()
    const discard = new AbortController()
    const reading = claudeTokenReader('/unused', 'unused', spawn)(60_000, discard.signal)
    discard.abort()
    await expect(reading).rejects.toThrow(/claude_token_read_abandoned/)
    assert.ok(calls.includes('terminate'))
    const already = claudeTokenReader('/unused', 'unused', spawn)(60_000, discard.signal)
    await expect(already).rejects.toThrow(/claude_token_read_abandoned/)
  })

  test('the token the worker sends is the answer, and anything else is none', async () => {
    for (const [message, token] of [
      [{ token: 'synthetic-token' }, 'synthetic-token'],
      [{ token: null }, undefined],
      ['synthetic-token', undefined],
      [null, undefined],
    ] as const) {
      const { worker, calls, spawn } = fakeWorker()
      const reading = claudeTokenReader('/unused', 'unused', spawn)(10)
      worker.emit('message', message)
      // The worker's own exit after its answer changes nothing.
      worker.emit('exit', 0)
      assert.strictEqual(await reading, token)
      assert.notInclude(calls, 'terminate')
    }
  })

  test('a worker that fails or exits without an answer is a failed read', async (t) => {
    const time = manualClock()
    useClock(t, time.clock)
    for (const event of ['error', 'exit']) {
      const { worker, spawn } = fakeWorker()
      const reading = claudeTokenReader('/unused', 'unused', spawn)(10)
      worker.emit(event, new Error('failed'))
      await expect(reading).rejects.toThrow('claude_token_read_failed')
      assert.isUndefined(time.nextAt())
    }
  })
})
