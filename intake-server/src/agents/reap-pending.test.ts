import { assert, test, describe } from 'vitest'
import { ResearchReapPendingError } from '#/agents/reap-pending.ts'
import { NativeSessionError } from '#/agents/failures/failure-model.ts'
import { IntakeError } from '#/errors/intake-error.ts'

describe('reap-pending', () => {
  test('the error keeps its code and message and carries its cause', () => {
    const cause = new Error('socket closed')
    const error = new ResearchReapPendingError({ cause })

    assert.ok(error instanceof IntakeError)
    assert.strictEqual(error.code, 'research_reap_unconfirmed')
    assert.strictEqual(error.message, 'research_reap_unconfirmed')
    assert.strictEqual(error.cause, cause)
    assert.strictEqual(error.interruption, undefined)
  })

  test('the stored interruption is kept apart from the logged cause', () => {
    const cause = new Error('socket closed')
    const interruption = new NativeSessionError('agent_vm_unavailable')
    const error = new ResearchReapPendingError({ cause, interruption })

    assert.strictEqual(error.cause, cause)
    assert.strictEqual(error.interruption, interruption)
  })
})
