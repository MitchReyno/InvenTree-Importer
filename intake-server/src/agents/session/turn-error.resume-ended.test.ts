import { useSystemClock } from '#test/support/clocks.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NativeSessionError } from '#/agents/failures/failure-model.ts'
import { ClaudeEndedBeforeAdmission } from '#/agents/session/claude-session-admission.ts'
import { cliEndedBeforeInit } from '#/agents/session/session-adapters.ts'
import { describe } from 'node:test'

useSystemClock()

describe('session-resume-ended', () => {
  test('every form a CLI ending before init can take is recognised', () => {
    // The result frame read in admission, the exit seen first, and a write the exit beat.
    assert.equal(cliEndedBeforeInit(new ClaudeEndedBeforeAdmission()), true)
    assert.equal(cliEndedBeforeInit(new NativeSessionError('agent_process_failed')), true)
    assert.equal(cliEndedBeforeInit(new NativeSessionError('agent_input_closed')), true)
  })

  test('a refusal or a memory kill before init is not taken for an ended CLI', () => {
    for (const code of [
      'agent_protocol_invalid',
      'agent_policy_refused',
      'agent_tool_refused',
      'agent_memory_exhausted',
      'agent_admission_timeout',
    ]) {
      assert.equal(cliEndedBeforeInit(new NativeSessionError(code)), false, code)
    }
    assert.equal(cliEndedBeforeInit(new Error('agent_process_failed')), false)
  })
})
