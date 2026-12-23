import { assert, describe, test } from 'vitest'
import {
  isSessionProfile,
  sessionProfiles,
  vmAgentProfile,
  vmToolProfile,
  webAccess,
} from './session-policy.ts'

describe('session-policy', () => {
  test('only the VM tool profile reaches the web', () => {
    const profiles = Object.keys(sessionProfiles)

    assert.deepEqual(profiles.filter(vmToolProfile), ['shared-vm-agent/4'])
    assert.deepEqual(profiles.filter(vmAgentProfile), ['shared-vm-agent/1', 'shared-vm-agent/4'])
    assert.deepEqual(
      [...profiles, undefined].filter((profile) => webAccess(profile) === 'available'),
      ['shared-vm-agent/4'],
    )
  })

  test('a profile is one of those listed, not a name every object has', () => {
    assert.isTrue(isSessionProfile('native-agent/2'))
    for (const name of ['shared-vm-agent/9', 'toString', '__proto__', '']) {
      assert.isFalse(isSessionProfile(name), name)
    }
  })
})
