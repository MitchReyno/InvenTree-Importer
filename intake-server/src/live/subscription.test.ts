import { assert, describe, test, vi } from 'vitest'
import { LIVE_PROTOCOL } from '@invimport/contracts'
import { readSubscription } from './subscription.ts'

describe('subscription', () => {
  const STREAM_A = '10000000-0000-4000-8000-000000000001'
  const STREAM_B = '10000000-0000-4000-8000-000000000002'
  const TOKEN = 'a'.repeat(64)
  const cursors = [
    { stream_id: STREAM_A, sequence: '9007199254740993' },
    { stream_id: STREAM_B, sequence: '1' },
  ]
  const subscribe = { type: 'subscribe', protocol: LIVE_PROTOCOL, csrf_token: TOKEN, cursors }
  const knownToken = (token: string) => token === TOKEN

  const invalid = { accepted: false, code: 1008, reason: 'invalid_subscription' } as const
  const refused = { accepted: false, code: 1008, reason: 'subscription_refused' } as const
  const outdated = { accepted: false, code: 1002, reason: 'version_mismatch' } as const

  test('an authorized subscription is accepted with its exact cursors', () => {
    assert.deepStrictEqual(readSubscription(JSON.stringify(subscribe), knownToken), {
      accepted: true,
      cursors: [
        { stream_id: STREAM_A, sequence: '9007199254740993' },
        { stream_id: STREAM_B, sequence: '1' },
      ],
    })
    assert.deepStrictEqual(
      readSubscription(JSON.stringify({ ...subscribe, cursors: [] }), knownToken),
      { accepted: true, cursors: [] },
    )
  })

  test('another protocol needs an update, whatever else is wrong with the message', () => {
    const authorized = vi.fn(knownToken)
    for (const message of [
      { ...subscribe, protocol: 'bench-intake-live/2' },
      { protocol: 'bench-intake-live/2' },
      { ...subscribe, protocol: 3, csrf_token: 'unknown' },
    ]) {
      assert.deepStrictEqual(readSubscription(JSON.stringify(message), authorized), outdated)
    }
    assert.strictEqual(authorized.mock.calls.length, 0)
  })

  test('a message that is not a subscription is invalid, and its token is never checked', () => {
    const authorized = vi.fn(knownToken)
    for (const text of [
      '',
      'null',
      '"subscribe"',
      '[]',
      '{',
      JSON.stringify({ type: 'cancel', run_id: STREAM_A }),
      JSON.stringify({ ...subscribe, batch_id: null }),
      JSON.stringify({ ...subscribe, cursors: [cursors[0], cursors[0]] }),
      // A repeated key: `JSON.parse` would take the last one.
      `{"protocol":"bench-intake-live/2",${JSON.stringify(subscribe).slice(1)}`,
    ]) {
      assert.deepStrictEqual(readSubscription(text, authorized), invalid, text)
    }
    assert.strictEqual(authorized.mock.calls.length, 0)
  })

  test('an unknown token, or one stream at two positions, is refused', () => {
    assert.deepStrictEqual(
      readSubscription(JSON.stringify({ ...subscribe, csrf_token: 'b'.repeat(64) }), knownToken),
      refused,
    )
    assert.deepStrictEqual(
      readSubscription(
        JSON.stringify({ ...subscribe, cursors: [cursors[0], { ...cursors[0], sequence: '1' }] }),
        knownToken,
      ),
      refused,
    )
  })
})
