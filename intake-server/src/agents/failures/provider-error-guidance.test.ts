import { assert, describe, test } from 'vitest'
import {
  CLAUDE_ERROR_KINDS,
  CLAUDE_RESULT_TYPES,
  CODEX_ERROR_KINDS,
  type SessionFailureDto,
} from '@invimport/contracts'
import { providerErrorGuidance } from './provider-error-guidance.ts'

type Provider = 'claude' | 'codex'
type ProviderError = NonNullable<SessionFailureDto['provider_error']>

function guidance(provider: Provider, kind: string, more: Partial<ProviderError> = {}) {
  return providerErrorGuidance(provider, { kind, result: null, http_status: null, ...more })
}

/** The words an operator reads: only a category's own text is left out. */
function words(provider: Provider, kind: string, more: Partial<ProviderError> = {}) {
  const { summary = '', recovery = '' } = guidance(provider, kind, more)
  return `${summary} ${recovery}`
}

/** Each kind's category, written out: moving one is a deliberate change of the advice. */
const CATEGORIES: Record<Provider, Record<string, SessionFailureDto['category']>> = {
  claude: {
    authentication_failed: 'authentication',
    oauth_org_not_allowed: 'authentication',
    account_on_hold: 'authentication',
    verification_required: 'authentication',
    billing_error: 'resources',
    rate_limit: 'resources',
    overloaded: 'provider_network',
    invalid_request: 'validation',
    model_not_found: 'configuration',
    server_error: 'provider_network',
    unknown: 'internal',
    max_output_tokens: 'resources',
    cloud_credential_error: 'authentication',
  },
  codex: {
    contextWindowExceeded: 'resources',
    sessionBudgetExceeded: 'resources',
    usageLimitExceeded: 'resources',
    rateLimitExceeded: 'resources',
    flexUnavailable: 'provider_network',
    serverOverloaded: 'provider_network',
    modelNotFound: 'configuration',
    policyCapacityUnavailable: 'provider_network',
    cyberPolicy: 'tool_policy',
    misalignmentPolicyViolation: 'tool_policy',
    tooManyDenials: 'tool_policy',
    internalServerError: 'provider_network',
    unauthorized: 'authentication',
    badRequest: 'validation',
    threadRollbackFailed: 'provider_network',
    sandboxError: 'configuration',
    other: 'internal',
    httpConnectionFailed: 'provider_network',
    responseStreamConnectionFailed: 'provider_network',
    responseStreamDisconnected: 'provider_network',
    responseTooManyFailedAttempts: 'provider_network',
    activeTurnNotSteerable: 'provider_network',
  },
}

/** What each kind's summary must say; a kind left out takes its category's own words. */
const SUMMARIES: Record<Provider, Record<string, RegExp>> = {
  claude: {
    oauth_org_not_allowed: /refused the signed-in account/,
    account_on_hold: /refused the signed-in account/,
    verification_required: /refused the signed-in account/,
    billing_error: /billing problem/,
    rate_limit: /limited the account's requests/,
    overloaded: /had no capacity/,
    invalid_request: /request as invalid/,
    model_not_found: /doesn't offer the chosen model/,
    server_error: /had a server error/,
    unknown: /without naming its cause/,
    max_output_tokens: /output limit/,
  },
  codex: {
    contextWindowExceeded: /context window/,
    sessionBudgetExceeded: /used up its budget/,
    usageLimitExceeded: /usage limit/,
    rateLimitExceeded: /limited the account's requests/,
    flexUnavailable: /had no capacity/,
    serverOverloaded: /had no capacity/,
    modelNotFound: /doesn't offer the chosen model/,
    policyCapacityUnavailable: /had no capacity/,
    cyberPolicy: /under its own policy/,
    misalignmentPolicyViolation: /under its own policy/,
    tooManyDenials: /actions were refused/,
    internalServerError: /had a server error/,
    badRequest: /request as invalid/,
    threadRollbackFailed: /couldn't change the conversation/,
    sandboxError: /sandbox failed/,
    other: /without naming its cause/,
    activeTurnNotSteerable: /couldn't change the conversation/,
  },
}

const CONNECTION_KINDS = [
  'httpConnectionFailed',
  'responseStreamConnectionFailed',
  'responseStreamDisconnected',
  'responseTooManyFailedAttempts',
]

describe('provider-error-guidance', () => {
  test("every listed kind has its category, and only a connection failure takes the network's words", () => {
    for (const [provider, kinds] of [
      ['claude', CLAUDE_ERROR_KINDS],
      ['codex', CODEX_ERROR_KINDS],
    ] as const) {
      assert.deepEqual(Object.keys(CATEGORIES[provider]).sort(), [...kinds].sort())
      for (const kind of kinds) {
        const given = guidance(provider, kind)
        assert.strictEqual(given.category, CATEGORIES[provider][kind], kind)
        const says = SUMMARIES[provider][kind]
        if (says) {
          assert.match(given.summary ?? '', says, kind)
        } else {
          assert.isUndefined(given.summary, kind)
        }
        if (given.category === 'provider_network') {
          // Without words of its own, a kind reads as the category: a failed connection.
          assert.strictEqual(given.summary === undefined, CONNECTION_KINDS.includes(kind), kind)
        }
        assert.notMatch(words(provider, kind), /connection|network/i, kind)
      }
    }
  })

  test('the advice says what the kind proves', () => {
    const usage = words('codex', 'usageLimitExceeded')
    assert.match(usage, /usage limit/)
    assert.match(usage, /credit or plan/)
    assert.match(words('claude', 'billing_error'), /billing/)
    for (const rate of [words('claude', 'rate_limit'), words('codex', 'rateLimitExceeded')]) {
      assert.match(rate, /Wait a while, then run the step again/)
    }
    const context = words('codex', 'contextWindowExceeded')
    assert.match(context, /context window/)
    assert.match(context, /fresh session/)
    assert.notMatch(context, /credit|plan|Wait/)
  })

  test('an unnamed error takes what its result type or HTTP status proves, else general words', () => {
    const general = guidance('claude', 'unknown')
    assert.strictEqual(general.category, 'internal')
    // Codex names no kind as `other`, or with one this build doesn't list.
    assert.deepEqual(guidance('codex', 'other'), general)
    assert.deepEqual(guidance('codex', 'unknown'), general)
    assert.deepEqual(guidance('claude', 'toString'), general)

    for (const result of CLAUDE_RESULT_TYPES) {
      const given = words('claude', 'unknown', { result })
      if (result === 'error_max_turns') {
        assert.match(given, /turn limit/)
      } else {
        assert.strictEqual(given, words('claude', 'unknown'), result)
      }
    }
    for (const [status, same] of [
      [400, 'invalid_request'],
      [401, 'authentication_failed'],
      [402, 'billing_error'],
      [429, 'rate_limit'],
      [500, 'server_error'],
      [503, 'server_error'],
      [529, 'overloaded'],
    ] as const) {
      assert.deepEqual(
        guidance('claude', 'unknown', { http_status: status, result: 'success' }),
        guidance('claude', same),
        String(status),
      )
    }
    assert.match(words('claude', 'unknown', { http_status: 403 }), /refused access/)
    assert.deepEqual(guidance('claude', 'unknown', { http_status: 418 }), general)
  })

  test('a named kind outranks the result type and status beside it', () => {
    assert.deepEqual(
      guidance('claude', 'rate_limit', { result: 'error_max_turns', http_status: 500 }),
      guidance('claude', 'rate_limit'),
    )
  })

  test('a connection kind with a refusal status was answered, so it takes the refusal', () => {
    for (const kind of CONNECTION_KINDS) {
      assert.deepEqual(
        guidance('codex', kind, { http_status: 429 }),
        guidance('codex', 'rateLimitExceeded'),
      )
      assert.deepEqual(
        guidance('codex', kind, { http_status: 401 }),
        guidance('codex', 'unauthorized'),
      )
      // A gateway's 5xx may stand between the app and the provider.
      assert.deepEqual(guidance('codex', kind, { http_status: 503 }), guidance('codex', kind))
    }
  })
})
