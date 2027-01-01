import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { recoveryWorkflowId } from './recovery-command.ts'

describe('recovery-command', () => {
  test('each recovery dispatch has a workflow of its own, the same each time', () => {
    const [one, two] = [testId('a', 1), testId('a', 2)]

    assert.strictEqual(recoveryWorkflowId(one), `manual-recovery:${one}`)
    assert.notStrictEqual(recoveryWorkflowId(one), recoveryWorkflowId(two))
  })
})
