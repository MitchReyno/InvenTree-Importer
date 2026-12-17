import { assert } from '@invimport/test-kit/assert'
import { expect, test, describe } from 'vitest'
import { cutoverPhase } from '#/config.ts'
import { VM_AGENT_DRAIN_ENABLED } from '#/agents/drain-build.ts'

describe('cutover-phase', () => {
  const VM3 = { INTAKE_PROCESSING_PROFILE: 'shared-vm-agent/3' }
  const VM4 = { INTAKE_PROCESSING_PROFILE: 'shared-vm-agent/4' }

  test('the build ships with the drain enabled', () => {
    assert.strictEqual(VM_AGENT_DRAIN_ENABLED, true)
  })

  test('a disabled build refuses the drain setting and runs no admission check', () => {
    expect(() => cutoverPhase({ ...VM3, INTAKE_VM_AGENT_DRAIN: 'true' }, false)).toThrow(
      expect.objectContaining({
        message: 'vm_agent_drain_disabled',
      }),
    )
    // Every other start takes no part, the switched profile's included.
    for (const env of [{}, VM3, VM4, { ...VM3, INTAKE_VM_AGENT_DRAIN: 'false' }]) {
      assert.strictEqual(cutoverPhase(env, false), undefined)
    }
  })

  test('an enabled build drains /3, checks admission for /4, and leaves other starts alone', () => {
    assert.strictEqual(cutoverPhase({ ...VM3, INTAKE_VM_AGENT_DRAIN: 'true' }, true), 'drain')
    assert.strictEqual(cutoverPhase({ ...VM4, INTAKE_VM_AGENT_DRAIN: 'false' }, true), 'switched')
    assert.strictEqual(cutoverPhase(VM4, true), 'switched')
    assert.strictEqual(cutoverPhase({ ...VM4, INTAKE_VM_AGENT_DRAIN: '' }, true), 'switched')
    // A `/3` start with the setting off, as after a drain launch, is still `/3`: no check.
    assert.strictEqual(cutoverPhase({ ...VM3, INTAKE_VM_AGENT_DRAIN: 'false' }, true), undefined)
    assert.strictEqual(
      cutoverPhase({ INTAKE_PROCESSING_PROFILE: 'synthetic-session/1' }, true),
      undefined,
    )
  })

  test('only /3 drains, and only true or false is a drain setting', () => {
    for (const profile of ['shared-vm-agent/4', 'synthetic-session/1', undefined]) {
      expect(() =>
        cutoverPhase({ INTAKE_PROCESSING_PROFILE: profile, INTAKE_VM_AGENT_DRAIN: 'true' }, true),
      ).toThrow(expect.objectContaining({ message: 'unsupported_vm_agent_drain' }))
    }
    for (const value of ['1', 'TRUE', 'yes', ' true']) {
      for (const enabled of [true, false]) {
        expect(() => cutoverPhase({ ...VM3, INTAKE_VM_AGENT_DRAIN: value }, enabled)).toThrow(
          expect.objectContaining({
            message: 'invalid_vm_agent_drain',
          }),
        )
      }
    }
  })
})
