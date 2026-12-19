import { assert, describe, test } from 'vitest'
import { vmProfile, workerRuns } from './worker-profiles.ts'

describe('worker-profiles', () => {
  test('only the kept VM profiles run in the VM', () => {
    assert.strictEqual(vmProfile('shared-vm-agent/1'), true)
    assert.strictEqual(vmProfile('shared-vm-agent/4'), true)
    for (const profile of ['native-agent/2', 'synthetic-session/1', undefined]) {
      assert.strictEqual(vmProfile(profile), false, String(profile))
    }
  })

  test('a VM worker claims only its own profile, and a host worker no VM profile', () => {
    assert.strictEqual(workerRuns('shared-vm-agent/4', 'shared-vm-agent/4'), true)
    assert.strictEqual(workerRuns('shared-vm-agent/4', 'shared-vm-agent/1'), false)
    assert.strictEqual(workerRuns('shared-vm-agent/4', 'native-agent/2'), false)
    assert.strictEqual(workerRuns('native-agent/2', 'synthetic-session/1'), true)
    assert.strictEqual(workerRuns(undefined, 'native-agent/2'), true)
    assert.strictEqual(workerRuns('native-agent/2', 'shared-vm-agent/4'), false)
  })
})
