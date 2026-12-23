import type { SessionFailureDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import type { Pool } from 'pg'
import { assert, describe, test } from 'vitest'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { FAKE_BINDING } from '#test/support/fake-media-batch.ts'
import { lotInput } from '#test/support/fake-lot-work.ts'
import type { DisplayProviderStatuses } from './provider-status-channel.ts'
import { readProviderStatus } from './provider-status.service.ts'

useSystemClock()

const CHECKED = '2026-01-01T00:00:00.000Z'
const SAVED: DisplayProviderStatuses['claude'] = {
  state: 'saved',
  version_id: 'a'.repeat(32),
  saved_at: '2025-12-31T00:00:00.000Z',
  checked_at: CHECKED,
}
const SIGNED_IN: DisplayProviderStatuses['codex'] = {
  state: 'signed_in',
  version_id: 'b'.repeat(32),
  checked_at: CHECKED,
  refreshing: true,
}

/** Claude's latest subscription session, which the provider refused to sign in. */
const REFUSED = {
  id: testId('6', 1),
  category: 'authentication',
  summary: 'Claude refused the sign-in.',
  recovery: 'Sign in again.',
  details_available: true,
  attempt_id: testId('a', 1),
  lineage_id: testId('2', 1),
  turn: '1',
  timestamp: CHECKED,
  correlation_id: testId('6', 9),
  code: 'agent_turn_failed',
  stage: 'turn',
  provider: 'claude',
  model: null,
  cli_version: null,
  provider_session_id: null,
  causes: [],
  truncated: false,
  provider_error: { kind: 'authentication_failed', result: null, http_status: 401 },
} as SessionFailureDto

/** The status the page reads when the guest answers with `statuses`. */
function read(statuses: DisplayProviderStatuses | undefined, refused = false) {
  const { bytes, digest } = lotInput(testId('1', 1))
  const { pool } = fakePool([
    // `selectLatestSignInSessions`
    {
      match: 'WITH scoped AS',
      reply: () =>
        refused
          ? [
              {
                attempt_id: REFUSED.attempt_id,
                provider: 'claude',
                manifest_bytes: bytes,
                manifest_digest: digest,
                failure_id: REFUSED.id,
                diagnostic: REFUSED,
              },
            ]
          : [],
    },
  ])
  return readProviderStatus(
    pool as unknown as Pool,
    FAKE_BINDING as unknown as ProcessingConfig,
    async () => ({ statuses, readAt: new Date(CHECKED) }),
  )
}

describe('provider-status.service', () => {
  test('each provider’s sign-in is shown without naming the version it is', async () => {
    assert.deepEqual(await read({ claude: SAVED, codex: SIGNED_IN }), {
      claude: {
        state: 'saved',
        saved_at: '2025-12-31T00:00:00.000Z',
        checked_at: CHECKED,
        last_sign_in_failure: null,
      },
      codex: {
        state: 'signed_in',
        checked_at: CHECKED,
        refreshing: true,
        last_sign_in_failure: null,
      },
      read_at: CHECKED,
    })
  })

  test('a provider with nothing saved, or that could not be read, says which', async () => {
    const { claude, codex } = await read({
      claude: { state: 'not_saved', checked_at: CHECKED },
      codex: { state: 'unknown', reason: 'vm_unreachable' },
    })

    assert.deepEqual(claude, {
      state: 'not_saved',
      checked_at: CHECKED,
      last_sign_in_failure: null,
    })
    assert.deepEqual(codex, {
      state: 'unknown',
      reason: 'vm_unreachable',
      last_sign_in_failure: null,
    })

    const unread = await read({
      claude: { state: 'unknown', reason: 'vm_unreachable' },
      codex: SIGNED_IN,
    })
    assert.deepInclude(unread.claude, { state: 'unknown', reason: 'vm_unreachable' })
  })

  test('with no worker to ask, the last refused sign-in still shows', async () => {
    const { claude, codex } = await read(undefined, true)

    assert.deepEqual(claude, {
      state: 'unknown',
      reason: 'worker_unavailable',
      last_sign_in_failure: {
        attempt_id: REFUSED.attempt_id,
        failure_id: REFUSED.id,
        failed_at: CHECKED,
      },
    })
    assert.deepEqual(codex, {
      state: 'unknown',
      reason: 'worker_unavailable',
      last_sign_in_failure: null,
    })
  })

  test('the failure shows beside whatever state Claude is in', async () => {
    for (const claude of [
      SAVED,
      { state: 'not_saved', checked_at: CHECKED },
      { state: 'unknown', reason: 'vm_unreachable' },
    ] as DisplayProviderStatuses['claude'][]) {
      const seen = await read({ claude, codex: SIGNED_IN }, true)
      assert.strictEqual(seen.claude.last_sign_in_failure?.failure_id, REFUSED.id, claude.state)
    }
  })
})
