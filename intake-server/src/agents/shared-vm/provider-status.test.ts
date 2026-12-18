import { assert, describe, expect, test } from 'vitest'
import {
  guestProviderStatus,
  LEGACY_STATUS_PROTOCOLS,
  STATUS_PROTOCOL,
  type StatusProvider,
} from './provider-status.ts'

describe('provider-status', () => {
  const version = 'a'.repeat(32)
  const facts = {
    version_id: version,
    default: { version_id: version, epoch: 'e'.repeat(32), generation: 4 },
  }
  const none = { version_id: null, default: { ...facts.default, version_id: null } }
  const savedAt = '2026-12-01T01:00:00.000Z'

  const accepted: [StatusProvider, unknown][] = [
    ['claude', { provider: 'claude', state: 'saved', saved_at: savedAt, ...facts }],
    ['claude', { provider: 'claude', state: 'saved', saved_at: null, ...facts }],
    ['claude', { provider: 'claude', state: 'not_saved', ...none }],
    ['codex', { provider: 'codex', state: 'signed_in', age_ms: 0, refreshing: true, ...facts }],
    [
      'codex',
      { provider: 'codex', state: 'signed_out', age_ms: 90_000, refreshing: false, ...none },
    ],
    ['codex', { provider: 'codex', state: 'checking', ...facts }],
    ['claude', { provider: 'claude', state: 'busy' }],
    ['codex', { provider: 'codex', state: 'timeout' }],
    ['codex', { provider: 'codex', state: 'unavailable' }],
  ]

  test('each listed answer is passed on as it was sent', () => {
    for (const [provider, answer] of accepted) {
      assert.deepEqual(guestProviderStatus(provider, answer), answer)
    }
  })

  test("an answer with a key or state the protocol doesn't list is refused", () => {
    const revision = '9f7a2b3c-1d4e-4f5a-8b6c-7d8e9f0a1b2c'
    const refused: [StatusProvider, unknown][] = [
      // What a `bench-provider-status/2` guest answered.
      ['claude', { provider: 'claude', state: 'saved', revision, saved_at: savedAt, ...facts }],
      ['claude', { provider: 'claude', state: 'not_saved', revision, ...none }],
      ['codex', { provider: 'codex', state: 'signing_in', age_ms: 0, refreshing: false, ...none }],
      ['claude', { provider: 'claude', state: 'saved', saved_at: savedAt, ...facts, token: 'x' }],
      ['claude', { provider: 'claude', state: 'saved', saved_at: 'yesterday', ...facts }],
      ['claude', { provider: 'claude', state: 'saved', ...facts }],
      ['claude', { provider: 'claude', state: 'not_saved', version_id: null }],
      [
        'claude',
        { provider: 'claude', state: 'signed_in', age_ms: 0, refreshing: false, ...facts },
      ],
      ['codex', { provider: 'codex', state: 'not_saved', ...none }],
      ['codex', { provider: 'codex', state: 'signed_in', age_ms: -1, refreshing: false, ...facts }],
      ['codex', { provider: 'codex', state: 'signed_in', age_ms: 0, ...facts }],
      ['codex', { provider: 'codex', state: 'checking', age_ms: 0, ...facts }],
      ['codex', { provider: 'codex', state: 'busy', ...facts }],
      ['codex', { provider: 'claude', state: 'busy' }],
      ['claude', null],
      ['claude', [{ provider: 'claude', state: 'busy' }]],
    ]
    for (const [provider, answer] of refused) {
      expect(() => guestProviderStatus(provider, answer), JSON.stringify(answer)).toThrow(
        'invalid_provider_status',
      )
    }
  })

  test('the greeting is version 3, and both earlier versions are named as outdated', () => {
    assert.strictEqual(STATUS_PROTOCOL, 'bench-provider-status/3')
    assert.deepEqual(
      [...LEGACY_STATUS_PROTOCOLS],
      ['bench-provider-status/1', 'bench-provider-status/2'],
    )
  })
})
