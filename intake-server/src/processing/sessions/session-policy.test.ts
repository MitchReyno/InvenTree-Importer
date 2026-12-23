import { assert, describe, test } from 'vitest'
import {
  hostStageInput,
  isSessionProfile,
  selectableProfile,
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

  test('a retired profile still names stored sessions, but nothing can start on it', () => {
    for (const profile of ['native-agent/2', 'shared-vm-agent/1']) {
      assert.isTrue(isSessionProfile(profile), profile)
      assert.isFalse(selectableProfile(profile), profile)
    }
    for (const profile of ['synthetic-session/1', 'native-agent/3', 'shared-vm-agent/4']) {
      assert.isTrue(selectableProfile(profile), profile)
    }
    assert.isFalse(selectableProfile('toString'))
  })

  for (const [profile_id, schema_version, host] of [
    ['native-agent/3', 'bench-intake-input/7', true],
    ['native-agent/2', 'bench-intake-input/6', false],
    ['shared-vm-agent/4', 'bench-intake-input/7', false],
    ['synthetic-session/1', 'bench-intake-input/7', false],
  ] as const) {
    test(`${profile_id} on ${schema_version} is ${host ? '' : 'not '}a host stage session`, () => {
      assert.strictEqual(hostStageInput({ profile_id, schema_version }), host)
    })
  }
})
