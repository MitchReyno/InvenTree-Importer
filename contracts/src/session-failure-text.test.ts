import { assert, describe, test } from 'vitest'
import { failureCauseText, UNINFORMATIVE_FAILURE_CODES } from './session-failure-text.ts'
import {
  CLAUDE_ERROR_KINDS,
  CODEX_ERROR_KINDS,
  SESSION_FAILURE_CODES,
  type SessionFailureCauseDto,
} from './session-failures.ts'

type ProviderError = NonNullable<SessionFailureCauseDto['provider_error']>

/** A cause whose code is only that the turn failed, unless the test says otherwise. */
const text = (
  change: Partial<Omit<SessionFailureCauseDto, 'provider_error'>> = {},
  error?: Partial<ProviderError>,
) =>
  failureCauseText({
    code: 'agent_turn_failed',
    provider: 'claude',
    ...change,
    ...(error
      ? { provider_error: { kind: 'unknown', result: null, http_status: null, ...error } }
      : {}),
  } as SessionFailureCauseDto)

describe('session-failure-text', () => {
  test('a code reads as a sentence about its provider', () => {
    assert.strictEqual(text({ code: 'agent_login_required' }), 'Claude needs you to sign in again')
    assert.strictEqual(
      text({ code: 'agent_process_failed', provider: 'codex' }),
      'The Codex process stopped unexpectedly',
    )
    assert.strictEqual(
      text({ code: 'agent_login_required', provider: null }),
      'The agent needs you to sign in again',
    )
  })

  test('the provider’s own error says more than the code, with its HTTP status if any', () => {
    assert.strictEqual(
      text({}, { kind: 'overloaded', http_status: 529 }),
      "Couldn't reach Claude: the API was overloaded (HTTP 529)",
    )
    assert.strictEqual(
      text({ provider: 'codex' }, { kind: 'usageLimitExceeded' }),
      "Codex's usage limit was reached",
    )
  })

  test('an error the provider did not name gives way to a code that says more', () => {
    assert.strictEqual(
      text({ code: 'agent_timeout' }, { http_status: 500 }),
      'Stopped: the turn ran past its time limit (HTTP 500)',
    )
    assert.strictEqual(text({}, {}), 'Claude reported an error without naming it')
    assert.strictEqual(
      text({ code: 'agent_timeout' }, { result: 'error_max_turns' }),
      'Stopped: Claude reached its turn limit',
    )
  })

  test('a kind only the other provider has is still put in words', () => {
    assert.strictEqual(
      text({ provider: null }, { kind: 'sandboxError' }),
      "The agent's sandbox failed",
    )
    assert.strictEqual(
      text({ provider: 'codex' }, { kind: 'billing_error' }),
      'Codex refused the request because of a billing problem',
    )
  })

  test('every listed code and kind is put in a sentence', () => {
    const sentences = [
      ...SESSION_FAILURE_CODES.map((code) => text({ code })),
      ...CLAUDE_ERROR_KINDS.map((kind) => text({}, { kind })),
      ...CODEX_ERROR_KINDS.map((kind) => text({ provider: 'codex' }, { kind })),
    ]

    for (const sentence of sentences) {
      assert.match(sentence, /^[A-Z].{10,}[a-z]$/, sentence)
      assert.notInclude(sentence, 'undefined')
    }
    assert.sameMembers([...UNINFORMATIVE_FAILURE_CODES], ['agent_turn_failed', 'agent_unknown'])
  })
})
