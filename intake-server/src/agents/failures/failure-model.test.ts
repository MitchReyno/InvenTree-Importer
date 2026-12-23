import { assert, describe, test } from 'vitest'
import {
  CLAUDE_ERROR_KINDS,
  CODEX_ERROR_KINDS,
  validate,
  type SessionContinuationDto,
} from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { MANUAL_WALL_START, manualClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import {
  categories,
  failureCauseCode,
  NativeSessionError,
  providerError,
  recoveryFor,
  refusedTool,
  retainedCause,
  retainedProviderError,
  retainedRefusedTool,
  sessionFailure,
} from './failure-model.ts'

useSystemClock()

const CONTEXT = {
  attemptId: testId('a', 1),
  lineageId: testId('b', 1),
  turn: '1',
  stage: 'turn',
} as const

/** A failure's record, checked against the contract it is served under. */
function failure(error: unknown, context: Partial<Parameters<typeof sessionFailure>[1]> = {}) {
  const record = sessionFailure(error, { ...CONTEXT, ...context })
  validate('SessionFailure', record)
  return record
}

describe('failure-model', () => {
  test('a typed failure keeps its code, and any other is unknown', (t) => {
    useClock(t, manualClock().clock)

    const typed = failure(new NativeSessionError('agent_login_required'))
    assert.deepInclude(typed, {
      code: 'agent_login_required',
      category: 'authentication',
      timestamp: new Date(MANUAL_WALL_START).toISOString(),
      causes: [],
      truncated: false,
    })
    for (const error of [
      new Error('agent_login_required'),
      new NativeSessionError('not_registered'),
      new NativeSessionError('toString'),
      'agent_login_required',
    ]) {
      const other = failure(error)
      assert.deepInclude(other, { code: 'agent_unknown', category: 'internal' })
      assert.notInclude(JSON.stringify(other), 'not_registered')
    }
  })

  test('every registered code has a summary the contract accepts', () => {
    for (const [code, category] of Object.entries(categories)) {
      assert.deepInclude(failure(new NativeSessionError(code)), { code, category })
    }
  })

  test('a failed turn reads as the cause its guest reported', () => {
    const cause = new NativeSessionError('agent_memory_exhausted')
    const own = failure(cause)
    const turn = failure(new NativeSessionError('agent_turn_failed', { cause }))

    assert.strictEqual(turn.code, 'agent_turn_failed')
    assert.deepEqual(
      [turn.category, turn.summary, turn.recovery],
      [own.category, own.summary, own.recovery],
    )
    // A provider's own error is the more specific fact.
    const reported = failure(
      new NativeSessionError('agent_turn_failed', {
        cause,
        providerError: { kind: 'rate_limit', result: null, http_status: 429 },
      }),
      { provider: 'claude' },
    )
    assert.strictEqual(reported.category, 'resources')
    assert.match(reported.recovery, /Wait a while/)
    assert.deepEqual(reported.provider_error, {
      kind: 'rate_limit',
      result: null,
      http_status: 429,
    })
  })

  test('every listed provider error reads within the contract, and names no connection it did not prove', () => {
    for (const [provider, kinds] of [
      ['claude', CLAUDE_ERROR_KINDS],
      ['codex', CODEX_ERROR_KINDS],
    ] as const) {
      for (const kind of kinds) {
        const turn = failure(
          new NativeSessionError('agent_turn_failed', {
            providerError: providerError(provider, { kind }),
          }),
          { provider },
        )
        const connection = /^(http|responseStream|responseTooMany)/.test(kind)
        assert.strictEqual(
          turn.summary === 'The provider connection or protocol failed.',
          connection,
          kind,
        )
        assert.strictEqual(
          turn.recovery ===
            'Check provider availability and connection settings before explicitly retrying.',
          connection,
          kind,
        )
      }
    }
  })

  test('a login failure keeps its own advice beside a provider error', () => {
    const login = failure(
      new NativeSessionError('agent_login_required', {
        providerError: providerError('claude', { kind: 'rate_limit', httpStatus: 401 }),
      }),
      { provider: 'claude' },
    )
    assert.strictEqual(login.category, 'authentication')
    assert.strictEqual(login.summary, 'The provider needs authentication.')
  })

  test('up to four causes are kept by code, a longer chain is marked, and a loop ends', () => {
    const chain = (length: number): Error =>
      new NativeSessionError('agent_timeout', length > 0 ? { cause: chain(length - 1) } : undefined)
    const loop = new Error('loop')
    loop.cause = loop

    assert.lengthOf(failure(chain(4)).causes, 4)
    assert.isFalse(failure(chain(4)).truncated)
    assert.lengthOf(failure(chain(5)).causes, 4)
    assert.isTrue(failure(chain(5)).truncated)
    assert.deepEqual(failure(loop).causes, [])
  })

  test("the session's facts are kept only in the form they should have", () => {
    const facts = {
      model: 'claude-opus-5-5',
      providerSessionId: testId('c', 1),
      cliVersion: '2.1.319',
    }
    const kept = failure(new Error('x'), { provider: 'claude', ...facts })

    assert.deepInclude(kept, {
      provider: 'claude',
      model: facts.model,
      provider_session_id: facts.providerSessionId,
      cli_version: facts.cliVersion,
    })
    const refused = failure(new Error('x'), {
      model: 'secret text',
      providerSessionId: '../etc',
      cliVersion: 'v2',
    })
    assert.deepInclude(refused, {
      provider: null,
      model: null,
      provider_session_id: null,
      cli_version: null,
    })
  })

  test("a provider's error is reduced to the listed kinds", () => {
    assert.deepEqual(
      providerError('claude', { kind: 'rate_limit', result: 'error_max_turns', httpStatus: 429 }),
      { kind: 'rate_limit', result: 'error_max_turns', http_status: 429 },
    )
    assert.deepEqual(
      providerError('claude', { kind: 'free text', result: 'free text', httpStatus: 99 }),
      { kind: 'unknown', result: null, http_status: null },
    )
    // Codex gives no result type, and Claude's kinds are not its own.
    assert.deepEqual(
      providerError('codex', { kind: 'rate_limit', result: 'error_max_turns', httpStatus: 600 }),
      { kind: 'unknown', result: null, http_status: null },
    )
    assert.strictEqual(
      providerError('codex', { kind: 'usageLimitExceeded', httpStatus: 100.5 }).http_status,
      null,
    )
  })

  test('a provider error from another process is checked again, and needs a provider', () => {
    const value = { kind: 'rate_limit', result: null, http_status: 429, extra: 'text' }

    assert.deepEqual(retainedProviderError('claude', value), {
      kind: 'rate_limit',
      result: null,
      http_status: 429,
    })
    for (const other of [null, 'text', [value]]) {
      assert.isUndefined(retainedProviderError('claude', other))
    }
    assert.isUndefined(retainedProviderError(null, value))
  })

  test('a refused tool is retained for a Codex refusal only, and checked again', () => {
    const codex = { provider: 'codex' } as const
    const named = refusedTool({
      event: 'item',
      type: 'mcpToolCall',
      server: 'codex',
      tool: 'read_mcp_resource',
    })
    const refused = new NativeSessionError('agent_tool_refused', { refusedTool: named })
    assert.deepEqual(failure(refused, codex).refused_tool, named)
    // A Claude turn, another code and a refusal that names nothing keep no field.
    const other = new NativeSessionError('agent_timeout', { refusedTool: named })
    assert.notProperty(failure(refused, { provider: 'claude' }), 'refused_tool')
    assert.notProperty(failure(other, codex), 'refused_tool')
    assert.notProperty(failure(new NativeSessionError('agent_tool_refused'), codex), 'refused_tool')

    const forged = { event: 'item', type: 'secret', server: 'intake', tool: 'secret', extra: 'x' }
    assert.deepEqual(retainedRefusedTool('codex', forged), {
      event: 'item',
      type: 'unknown',
      server: null,
      tool: null,
    })
    // An item's type is not a request's method.
    assert.strictEqual(refusedTool({ event: 'request', type: 'mcpToolCall' }).type, 'unknown')
    for (const value of [null, 'text', [named], { ...named, event: 'secret' }]) {
      assert.isUndefined(retainedRefusedTool('codex', value))
    }
    assert.isUndefined(retainedRefusedTool(null, named))
  })

  test('the most specific typed code is the cause, and an untyped error has none', () => {
    const inner = new NativeSessionError('agent_timeout')

    assert.strictEqual(failureCauseCode(inner), 'agent_timeout')
    assert.strictEqual(
      failureCauseCode(new NativeSessionError('agent_turn_failed', { cause: inner })),
      'agent_timeout',
    )
    assert.strictEqual(
      failureCauseCode(new NativeSessionError('agent_turn_failed', { cause: new Error('x') })),
      'agent_turn_failed',
    )
    assert.strictEqual(failureCauseCode(new Error('x', { cause: inner })), 'agent_unknown')
  })

  test('a cause from another process is kept when its code is registered', () => {
    assert.strictEqual(retainedCause('agent_timeout')?.code, 'agent_timeout')
    assert.strictEqual(retainedCause('agent_unknown')?.code, 'agent_unknown')
    for (const value of ['not_registered', 'toString', 5, undefined]) {
      assert.isUndefined(retainedCause(value))
    }
  })

  test("an interruption's advice follows the session, and other advice stays as stored", () => {
    const interrupted = { category: 'interrupted', recovery: 'stored' } as const
    const running = { action: 'running' } as SessionContinuationDto

    assert.match(recoveryFor(interrupted, running), /confirmed stopped/)
    assert.strictEqual(recoveryFor(interrupted, undefined), 'stored')
    assert.strictEqual(recoveryFor({ category: 'timeout', recovery: 'stored' }, running), 'stored')
  })
})
