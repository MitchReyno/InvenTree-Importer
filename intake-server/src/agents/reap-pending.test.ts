import { assert, test, describe } from 'vitest'
import { ResearchReapPendingError } from '#/agents/reap-pending.ts'
import { IntakeError } from '#/errors/intake-error.ts'

describe('reap-pending', () => {
  test('the error keeps its code and message and carries its cause', () => {
    const cause = new Error('socket closed')
    const error = new ResearchReapPendingError({ cause })

    assert.ok(error instanceof IntakeError)
    assert.strictEqual(error.code, 'research_reap_unconfirmed')
    assert.strictEqual(error.message, 'research_reap_unconfirmed')
    assert.strictEqual(error.cause, cause)
  })
})
