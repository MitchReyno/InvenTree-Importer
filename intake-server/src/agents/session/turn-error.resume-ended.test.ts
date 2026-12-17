import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import { NativeSessionError } from '#/agents/failures/failure-model.ts'
import { ClaudeEndedBeforeAdmission } from '#/agents/session/claude-session-admission.ts'
import { cliEndedBeforeInit } from '#/agents/session/session-adapters.ts'

useSystemClock()

describe('session-resume-ended', () => {
  test('every form a CLI ending before init can take is recognised', () => {
    // The result frame read in admission, the exit seen first, and a write the exit beat.
    assert.strictEqual(cliEndedBeforeInit(new ClaudeEndedBeforeAdmission()), true)
    assert.strictEqual(cliEndedBeforeInit(new NativeSessionError('agent_process_failed')), true)
    assert.strictEqual(cliEndedBeforeInit(new NativeSessionError('agent_input_closed')), true)
  })

  test('a refusal or a memory kill before init is not taken for an ended CLI', () => {
    for (const code of [
      'agent_protocol_invalid',
      'agent_policy_refused',
      'agent_tool_refused',
      'agent_memory_exhausted',
      'agent_admission_timeout',
    ]) {
      assert.strictEqual(cliEndedBeforeInit(new NativeSessionError(code)), false, code)
    }
    assert.strictEqual(cliEndedBeforeInit(new Error('agent_process_failed')), false)
  })
})
