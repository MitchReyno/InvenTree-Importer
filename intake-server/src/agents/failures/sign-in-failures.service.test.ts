import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { CLAUDE_ERROR_KINDS, CODEX_ERROR_KINDS } from '@invimport/contracts'
import { refusesCredential } from './sign-in-failures.service.ts'

describe('sign-in-failures', () => {
  test('only a refusal of the sign-in or of its account refuses the credential', () => {
    const refused = (provider: 'claude' | 'codex', kinds: readonly string[]) =>
      kinds.filter((kind) => refusesCredential(provider, { kind, http_status: null }))
    // Every kind each CLI reports: a new one must be placed on one side here.
    assert.deepEqual(refused('claude', ['unknown', ...CLAUDE_ERROR_KINDS]), [
      'authentication_failed',
      'oauth_org_not_allowed',
      'account_on_hold',
      'verification_required',
    ])
    assert.deepEqual(refused('codex', ['unknown', ...CODEX_ERROR_KINDS]), ['unauthorized'])
    // Claude's account kinds mean nothing from Codex.
    assert.deepEqual(refused('codex', CLAUDE_ERROR_KINDS), [])
  })

  test('a 401 refuses the credential whatever the kind, and a 403 alone does not', () => {
    for (const provider of ['claude', 'codex'] as const) {
      assert.equal(refusesCredential(provider, { kind: 'unknown', http_status: 401 }), true)
      assert.equal(refusesCredential(provider, { kind: 'unknown', http_status: 403 }), false)
    }
    assert.equal(refusesCredential('claude', { kind: 'invalid_request', http_status: 403 }), false)
    assert.equal(refusesCredential('claude', { kind: 'account_on_hold', http_status: 403 }), true)
  })
})
