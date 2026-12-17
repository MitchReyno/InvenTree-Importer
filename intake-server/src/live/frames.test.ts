import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import { LIVE_PROTOCOL } from '@invimport/contracts'
import { sendLiveFrame } from '#/live/frames.ts'

describe('frames', () => {
  test('slow projection peers are terminated before a frame can exceed the bounded send queue', () => {
    let sends = 0
    let terminated = false
    const peer = {
      readyState: 1 as const,
      bufferedAmount: 65530,
      send: () => {
        sends++
      },
      terminate: () => {
        terminated = true
      },
    }
    assert.strictEqual(sendLiveFrame(peer, { type: 'heartbeat', protocol: LIVE_PROTOCOL }), false)
    assert.strictEqual(sends, 0)
    assert.strictEqual(terminated, true)
    peer.bufferedAmount = 0
    assert.strictEqual(sendLiveFrame(peer, { type: 'heartbeat', protocol: LIVE_PROTOCOL }), true)
    assert.strictEqual(sends, 1)
  })
})
