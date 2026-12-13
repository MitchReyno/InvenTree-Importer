import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cutoverPhase } from '#/config.ts'
import { VM_AGENT_DRAIN_ENABLED } from '#/agents/drain-build.ts'
import { describe } from 'node:test'

describe('cutover-phase', () => {
  const VM3 = { INTAKE_PROCESSING_PROFILE: 'shared-vm-agent/3' }
  const VM4 = { INTAKE_PROCESSING_PROFILE: 'shared-vm-agent/4' }

  test('the build ships with the drain enabled', () => {
    assert.equal(VM_AGENT_DRAIN_ENABLED, true)
  })

  test('a disabled build refuses the drain setting and runs no admission check', () => {
    assert.throws(() => cutoverPhase({ ...VM3, INTAKE_VM_AGENT_DRAIN: 'true' }, false), {
      message: 'vm_agent_drain_disabled',
    })
    // Every other start takes no part, the switched profile's included.
    for (const env of [{}, VM3, VM4, { ...VM3, INTAKE_VM_AGENT_DRAIN: 'false' }]) {
      assert.equal(cutoverPhase(env, false), undefined)
    }
  })

  test('an enabled build drains /3, checks admission for /4, and leaves other starts alone', () => {
    assert.equal(cutoverPhase({ ...VM3, INTAKE_VM_AGENT_DRAIN: 'true' }, true), 'drain')
    assert.equal(cutoverPhase({ ...VM4, INTAKE_VM_AGENT_DRAIN: 'false' }, true), 'switched')
    assert.equal(cutoverPhase(VM4, true), 'switched')
    assert.equal(cutoverPhase({ ...VM4, INTAKE_VM_AGENT_DRAIN: '' }, true), 'switched')
    // A `/3` start with the setting off, as after a drain launch, is still `/3`: no check.
    assert.equal(cutoverPhase({ ...VM3, INTAKE_VM_AGENT_DRAIN: 'false' }, true), undefined)
    assert.equal(
      cutoverPhase({ INTAKE_PROCESSING_PROFILE: 'synthetic-session/1' }, true),
      undefined,
    )
  })

  test('only /3 drains, and only true or false is a drain setting', () => {
    for (const profile of ['shared-vm-agent/4', 'synthetic-session/1', undefined]) {
      assert.throws(
        () =>
          cutoverPhase({ INTAKE_PROCESSING_PROFILE: profile, INTAKE_VM_AGENT_DRAIN: 'true' }, true),
        { message: 'unsupported_vm_agent_drain' },
      )
    }
    for (const value of ['1', 'TRUE', 'yes', ' true']) {
      for (const enabled of [true, false]) {
        assert.throws(() => cutoverPhase({ ...VM3, INTAKE_VM_AGENT_DRAIN: value }, enabled), {
          message: 'invalid_vm_agent_drain',
        })
      }
    }
  })
})
