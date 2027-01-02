import { assert, describe, test } from 'vitest'
import { applyRunner, RunnerLockLostError } from './runner-lock.ts'

describe('runner-lock', () => {
  test('each deployment has a lock and a fence of its own', () => {
    const [first, second] = [applyRunner('one'), applyRunner('two')]
    const names = [first, second].flatMap(({ lock, fence }) => [lock.name, fence.name])

    assert.lengthOf([...new Set(names)], 4)
  })

  test('a lost lock names its cause', () => {
    const cause = new Error('terminating connection')
    const lost = applyRunner('one').lost(cause)

    assert.instanceOf(lost, RunnerLockLostError)
    assert.deepInclude(lost, { code: 'apply_runner_lock_lost', cause })
  })
})
