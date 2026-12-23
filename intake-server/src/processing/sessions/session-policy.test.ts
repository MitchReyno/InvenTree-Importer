import { assert, describe, test } from 'vitest'
import { hostStageInput } from './session-policy.ts'

describe('session-policy', () => {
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
