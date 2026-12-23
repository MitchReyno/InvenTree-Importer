import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { testId } from '@invimport/contracts/testing'
import {
  NativeSessionError,
  providerError,
  sessionFailure,
} from '#/agents/failures/failure-model.ts'
import { SessionResumeUnavailable } from '#/agents/session/session-adapters.ts'
import {
  finalFrame,
  readFinalFrame,
  readWorkerFrame,
  turnEndError,
  turnEndOf,
  workerFailure,
} from './turn-end.ts'

useSystemClock()

describe('shared-vm-worker-outcome', () => {
  /** The error the supervisor rebuilds from a worker frame, or undefined for any other frame. */
  function workerOutcomeError(message: Record<string, unknown>, provider: 'claude' | 'codex') {
    const end = readWorkerFrame(message, provider, () => {})
    return end && turnEndError(end)
  }

  const listed = { kind: 'invalid_request', result: 'error_during_execution', http_status: 400 }

  test("the tool worker's failure frame carries the provider error across the worker socket", () => {
    const failed = workerFailure(
      new NativeSessionError('agent_turn_failed', { providerError: listed }),
    )
    assert.deepEqual(failed, { outcome: 'agent_turn_failed', provider_error: listed })
    const crossed = workerOutcomeError(JSON.parse(JSON.stringify(failed)), 'claude')
    assert.ok(crossed instanceof NativeSessionError)
    assert.strictEqual(crossed.code, 'agent_turn_failed')
    assert.deepEqual(crossed.providerError, listed)

    const login = { kind: 'authentication_failed', result: null, http_status: null }
    const expired = workerFailure(
      new NativeSessionError('agent_login_required', { providerError: login }),
    )
    assert.deepEqual(expired, { outcome: 'agent_login_required', provider_error: login })
    assert.deepEqual(
      (workerOutcomeError(expired, 'claude') as NativeSessionError).providerError,
      login,
    )
  })

  test("a provider's limit reads the same from a VM turn as from a host's", () => {
    const context = {
      attemptId: testId('a', 1),
      lineageId: testId('b', 1),
      turn: '1',
      stage: 'turn',
      provider: 'codex',
    } as const
    const limit = new NativeSessionError('agent_turn_failed', {
      providerError: providerError('codex', { kind: 'usageLimitExceeded' }),
    })
    const worker = workerOutcomeError(JSON.parse(JSON.stringify(workerFailure(limit))), 'codex')
    const final = JSON.parse(JSON.stringify(finalFrame(turnEndOf(worker))))
    const vm = sessionFailure(turnEndError(readFinalFrame(final, 'codex', () => {})!), context)
    const host = sessionFailure(limit, context)

    for (const failure of [host, vm]) {
      assert.strictEqual(failure.code, 'agent_turn_failed')
      assert.strictEqual(failure.category, 'resources')
      assert.strictEqual(failure.summary, "The provider account's usage limit was reached.")
      assert.match(failure.recovery, /credit or plan/)
    }
    assert.deepEqual(vm.provider_error, host.provider_error)
  })

  test('the supervisor keeps only listed values and maps every other outcome as before', () => {
    const forged = workerOutcomeError(
      {
        outcome: 'agent_turn_failed',
        provider_error: { kind: 'API Error: secret', result: 'x', http_status: 7 },
      },
      'claude',
    ) as NativeSessionError
    assert.deepEqual(forged.providerError, { kind: 'unknown', result: null, http_status: null })
    // A refusal never carries one, and keeps its code.
    assert.deepEqual(
      workerFailure(new NativeSessionError('agent_tool_refused', { providerError: listed })),
      { outcome: 'agent_tool_refused' },
    )
    assert.strictEqual(
      (workerOutcomeError({ outcome: 'agent_tool_refused' }, 'claude') as NativeSessionError).code,
      'agent_tool_refused',
    )
    assert.ok(
      workerOutcomeError({ outcome: 'resume_unavailable' }, 'codex') instanceof
        SessionResumeUnavailable,
    )
    // An untyped error crosses as agent_unknown, never as its message.
    assert.deepEqual(workerFailure(new Error('secret detail')), {
      outcome: 'agent_turn_failed',
      cause: 'agent_unknown',
    })
    // A request frame is not a failure.
    assert.strictEqual(workerOutcomeError({ request: { mcp: '{}' } }, 'claude'), undefined)
  })

  test('the specific failure code behind a general outcome crosses the worker socket', () => {
    const frame = workerFailure(new NativeSessionError('agent_protocol_invalid'))
    assert.deepEqual(frame, { outcome: 'agent_turn_failed', cause: 'agent_protocol_invalid' })
    const crossed = workerOutcomeError(
      JSON.parse(JSON.stringify(frame)),
      'claude',
    ) as NativeSessionError
    assert.strictEqual(crossed.code, 'agent_turn_failed')
    assert.ok(crossed.cause instanceof NativeSessionError)
    assert.strictEqual(crossed.cause.code, 'agent_protocol_invalid')
    // An untyped worker error survives the socket as agent_unknown.
    const untyped = workerOutcomeError(workerFailure(new Error('EACCES: secret path')), 'claude')
    assert.strictEqual(
      ((untyped as NativeSessionError).cause as NativeSessionError).code,
      'agent_unknown',
    )
    // A cause that is not a registered code is dropped, however it is spelled.
    for (const cause of ['API Error: secret', 'agent_invented_code']) {
      const forged = workerOutcomeError({ outcome: 'agent_turn_failed', cause }, 'claude')
      assert.strictEqual((forged as NativeSessionError).cause, undefined, cause)
    }
  })

  test('an out-of-memory kill crosses the worker socket as the cause of a failed turn', () => {
    // A failed turn with a cause an older host doesn't know is still a failed turn there.
    const frame = workerFailure(new NativeSessionError('agent_memory_exhausted'))
    assert.deepEqual(frame, { outcome: 'agent_turn_failed', cause: 'agent_memory_exhausted' })
    const crossed = workerOutcomeError(JSON.parse(JSON.stringify(frame)), 'claude')
    assert.ok(crossed instanceof NativeSessionError)
    assert.strictEqual(crossed.code, 'agent_turn_failed')
    assert.strictEqual((crossed.cause as NativeSessionError).code, 'agent_memory_exhausted')
  })
})
