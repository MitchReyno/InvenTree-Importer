import { assert, test, describe } from 'vitest'
import { LONGEST_RETRY_MS, retryDelayMs, waitReason } from './dispatch-wait.ts'

describe('dispatch-wait', () => {
  describe('waitReason', () => {
    function coded(code: string) {
      return Object.assign(new Error('database said no'), { code })
    }

    test('a refused or unreadable writer waits; it can pass by itself or be put right', () => {
      assert.strictEqual(
        waitReason(new Error('writer_identity_changed')),
        'writer_identity_changed',
      )
      assert.strictEqual(
        waitReason(new Error('writer_identity_unreadable', { cause: new Error('502') })),
        'writer_identity_unreadable',
      )
    })

    test('a server whose version is unsupported or unreadable waits', () => {
      for (const reason of ['server_version_unsupported', 'server_version_unreadable']) {
        assert.strictEqual(waitReason(new Error(reason)), reason)
      }
    })

    test('a lost or refused database connection waits', () => {
      for (const error of [
        coded('ECONNREFUSED'),
        coded('ECONNRESET'),
        coded('ETIMEDOUT'),
        coded('08006'),
        coded('08001'),
        coded('57P01'),
        coded('57P03'),
        coded('53300'),
        coded('40001'),
        coded('40P01'),
        coded('28P01'),
        coded('28000'),
        coded('57014'),
        coded('25P03'),
        coded('55P03'),
        coded('57P05'),
        coded('53100'),
        coded('53200'),
        new Error('Connection terminated unexpectedly'),
        new Error('Connection terminated due to connection timeout'),
        new Error('timeout exceeded when trying to connect'),
      ]) {
        assert.strictEqual(waitReason(error), 'database_unavailable', String(error))
      }
    })

    test('a permanent refusal is not a wait, so it fails for good', () => {
      for (const error of [
        new Error('apply_runner_profile_refused'),
        new Error('manual_dispatch_authority_missing'),
        new Error('manual_dispatch_binding_mismatch'),
        coded('23505'),
        coded('42501'),
        coded('57P04'),
        coded('40003'),
        coded('58030'),
        coded('XX000'),
        new Error('Connection terminated by policy'),
        'writer_identity_changed',
        null,
      ]) {
        assert.strictEqual(waitReason(error), null, String(error))
      }
    })
  })

  describe('retryDelayMs', () => {
    test('doubles from two seconds and stays at a minute', () => {
      assert.deepEqual(
        [0, 1, 2, 3, 4, 5, 6, 40, 5000].map(retryDelayMs),
        [2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000, 60000],
      )
      assert.strictEqual(LONGEST_RETRY_MS, 60000)
    })
  })
})
