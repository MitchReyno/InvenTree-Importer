import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { expect, test, describe } from 'vitest'
import { nativeTurnOutcome } from './native-outcome.ts'
import { finalFrame } from './turn-end.ts'
import { NativeSessionError } from '#/agents/failures/failure-model.ts'
import { SessionResumeUnavailable } from '#/agents/session/session-adapters.ts'
import { ResearchReapPendingError } from '#/research/errors.ts'

useSystemClock()

describe('shared-vm-native-outcome', () => {
  test('the policy is published before the provider turn starts', async () => {
    const steps: string[] = []
    const outcome = await nativeTurnOutcome({
      publishPolicy: async () => {
        steps.push('publish')
      },
      run: async () => {
        steps.push('run')
      },
    })
    assert.deepEqual(outcome, { outcome: 'done' })
    assert.deepEqual(steps, ['publish', 'run'])
  })

  test('a policy that cannot be published is a recorded failure and the provider never starts', async () => {
    let runs = 0
    const outcome = await nativeTurnOutcome({
      publishPolicy: async () => {
        throw Object.assign(new Error('EROFS: read-only file system'), { code: 'EROFS' })
      },
      run: async () => {
        runs++
      },
    })
    assert.deepEqual(outcome, { outcome: 'agent_turn_failed', cause: 'agent_unknown' })
    assert.strictEqual(runs, 0)
  })

  test('provider failures keep their existing outcomes', async () => {
    const cases: [unknown, string][] = [
      [new SessionResumeUnavailable(), 'resume_unavailable'],
      [new NativeSessionError('agent_login_required'), 'agent_login_required'],
      // Only the typed provider error is a login failure, whatever a plain error says.
      [new Error('agent_login_required'), 'agent_turn_failed'],
      [new Error('anything else'), 'agent_turn_failed'],
      // Tool-policy refusals keep their codes, so the operator sees why the turn stopped.
      [new NativeSessionError('agent_tool_refused'), 'agent_tool_refused'],
      [new NativeSessionError('agent_policy_refused'), 'agent_policy_refused'],
      [new NativeSessionError('agent_timeout'), 'agent_turn_failed'],
    ]
    for (const [error, expected] of cases) {
      const outcome = await nativeTurnOutcome({
        run: async () => {
          throw error
        },
      })
      assert.strictEqual(outcome.outcome, expected)
    }
  })

  test('a pending reap still escapes so the coordinator keeps the slot', async () => {
    const pending = new ResearchReapPendingError()
    await expect(
      nativeTurnOutcome({
        run: async () => {
          throw pending
        },
      }),
    ).rejects.toSatisfy((value) => ((error) => error === pending)(value) === true)
  })

  test('a failed turn reports the provider error, and the final frame carries it', async () => {
    const providerError = {
      kind: 'rate_limit',
      result: 'error_during_execution',
      http_status: null,
    }
    const outcome = await nativeTurnOutcome({
      run: async () => {
        throw new NativeSessionError('agent_turn_failed', { providerError })
      },
    })
    assert.deepEqual(outcome, { outcome: 'agent_turn_failed', providerError })
    assert.deepEqual(finalFrame(outcome), {
      failure: 'agent_turn_failed',
      provider_error: providerError,
    })
    // A refusal or a journaled replay carries the outcome alone.
    assert.deepEqual(finalFrame({ outcome: 'agent_tool_refused', providerError }), {
      failure: 'agent_tool_refused',
    })
    assert.deepEqual(finalFrame({ outcome: 'agent_turn_failed' }), { failure: 'agent_turn_failed' })
    assert.deepEqual(finalFrame({ outcome: 'done' }), { done: true })
  })

  test('a failure more specific than its outcome reports its code, and the final frame carries it', async () => {
    const outcome = await nativeTurnOutcome({
      run: async () => {
        throw new NativeSessionError('agent_result_missing')
      },
    })
    assert.deepEqual(outcome, { outcome: 'agent_turn_failed', cause: 'agent_result_missing' })
    assert.deepEqual(finalFrame(outcome), {
      failure: 'agent_turn_failed',
      cause: 'agent_result_missing',
    })
    // A refusal is already specific, so it reports no separate cause.
    const refusal = await nativeTurnOutcome({
      run: async () => {
        throw new NativeSessionError('agent_tool_refused')
      },
    })
    assert.deepEqual(refusal, { outcome: 'agent_tool_refused' })
  })

  test('an out-of-memory kill is a failed turn that names its cause', async () => {
    const outcome = await nativeTurnOutcome({
      run: async () => {
        throw new NativeSessionError('agent_memory_exhausted')
      },
    })
    assert.deepEqual(outcome, { outcome: 'agent_turn_failed', cause: 'agent_memory_exhausted' })
  })
})
