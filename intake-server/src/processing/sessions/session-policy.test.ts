import { assert, describe, test } from 'vitest'
import {
  hostAgentProfile,
  isSessionProfile,
  sessionProfiles,
  vmAgentProfile,
  webAccess,
} from './session-policy.ts'

describe('session-policy', () => {
  test('only the VM profile runs in a guest and reaches the web', () => {
    const profiles = Object.keys(sessionProfiles)

    assert.deepEqual(profiles.filter(vmAgentProfile), ['shared-vm-agent/4'])
    assert.deepEqual(
      [...profiles, undefined].filter((profile) => webAccess(profile) === 'available'),
      ['shared-vm-agent/4'],
    )
  })

  test('a profile is one of those listed, not a name every object has', () => {
    for (const profile of ['synthetic-session/1', 'native-agent/3', 'shared-vm-agent/4']) {
      assert.isTrue(isSessionProfile(profile), profile)
    }
    for (const name of ['native-agent/2', 'shared-vm-agent/1', 'toString', '__proto__', '']) {
      assert.isFalse(isSessionProfile(name), name)
    }
  })

  test('only the host profile runs its sessions on the worker’s host', () => {
    assert.deepEqual(Object.keys(sessionProfiles).filter(hostAgentProfile), ['native-agent/3'])
    assert.isFalse(hostAgentProfile('native-agent/2'))
    assert.isFalse(hostAgentProfile(undefined))
  })
})
