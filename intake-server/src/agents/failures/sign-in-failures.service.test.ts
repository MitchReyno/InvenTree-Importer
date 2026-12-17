import { assert } from '@invimport/test-kit/assert'
import { describe, test } from 'vitest'
import { CLAUDE_ERROR_KINDS, CODEX_ERROR_KINDS } from '@invimport/contracts'
import { refusesCredential } from './sign-in-failures.service.ts'

describe('sign-in-failures', () => {
  test('only a refusal of the sign-in or of its account refuses the credential', () => {
    const sort = (provider: 'claude' | 'codex', kinds: readonly string[]) => ({
      refused: kinds.filter((kind) => refusesCredential(provider, { kind, http_status: null })),
      other: kinds.filter((kind) => !refusesCredential(provider, { kind, http_status: null })),
    })
    // Every kind each CLI reports is listed on its side: a new one fails here until it is placed.
    assert.deepEqual(sort('claude', CLAUDE_ERROR_KINDS), {
      refused: [
        'authentication_failed',
        'oauth_org_not_allowed',
        'account_on_hold',
        'verification_required',
      ],
      other: [
        'billing_error',
        'rate_limit',
        'overloaded',
        'invalid_request',
        'model_not_found',
        'server_error',
        'unknown',
        'max_output_tokens',
        'cloud_credential_error',
      ],
    })
    const codex = sort('codex', CODEX_ERROR_KINDS)
    assert.deepEqual(codex.refused, ['unauthorized'])
    assert.deepEqual(
      codex.other,
      CODEX_ERROR_KINDS.filter((kind) => kind !== 'unauthorized'),
    )
    // Claude's account kinds mean nothing from Codex.
    assert.deepEqual(sort('codex', CLAUDE_ERROR_KINDS).refused, [])
  })

  test('a 401 refuses the credential whatever the kind, and a 403 alone does not', () => {
    for (const provider of ['claude', 'codex'] as const) {
      assert.strictEqual(refusesCredential(provider, { kind: 'unknown', http_status: 401 }), true)
      assert.strictEqual(refusesCredential(provider, { kind: 'unknown', http_status: 403 }), false)
    }
    assert.strictEqual(
      refusesCredential('claude', { kind: 'invalid_request', http_status: 403 }),
      false,
    )
    assert.strictEqual(
      refusesCredential('claude', { kind: 'account_on_hold', http_status: 403 }),
      true,
    )
  })
})
