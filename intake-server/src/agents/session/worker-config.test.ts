import { assert, describe, expect, test } from 'vitest'
import { readSessionWorkerConfig } from './worker-config.ts'

describe('worker-config', () => {
  const DATABASE = 'postgresql://agent@127.0.0.1:5432/intake'
  const SCHEDULER = 'postgresql://scheduler@127.0.0.1:5432/scheduler'
  const SCRIPTED = {
    INTAKE_PROCESSING_PROFILE: 'synthetic-session/1',
    INTAKE_PROCESSING_CHANNEL_SECRET: 'disposable-synthetic-channel-secret',
    INTAKE_AGENT_SCHEDULER_DATABASE_URL: SCHEDULER,
    INTAKE_AGENT_DATABASE_URL: DATABASE,
    INTAKE_AGENT_STATE_ROOT: '/state',
  }
  const PAIRED = {
    ...SCRIPTED,
    INTAKE_PROCESSING_PROFILE: 'shared-vm-agent/4',
    INTAKE_VM_PAIR: '/pairing',
    INTAKE_VM_PORT: '14313',
    INTAKE_AGENT_PROTECTED_ORIGINS: 'http://inventory.test:8000',
  }

  test('a scripted worker reads its settings, with no VM bridge', () => {
    const read = readSessionWorkerConfig(SCRIPTED)
    assert.strictEqual(read.recoverOnly, false)
    assert.strictEqual(read.config.profileId, 'synthetic-session/1')
    assert.strictEqual(read.channelSecret, 'disposable-synthetic-channel-secret')
    assert.strictEqual(read.vmBridge, undefined)
    assert.strictEqual(read.schedulerUrl, SCHEDULER)
    assert.strictEqual(read.agentDatabaseUrl, DATABASE)
    assert.strictEqual(read.host.stateRoot, '/state')
  })

  test('a paired worker reads its bridge', () => {
    assert.deepEqual(readSessionWorkerConfig(PAIRED).vmBridge, {
      pair: '/pairing',
      port: 14313,
      protectedHosts: ['inventory.test'],
    })
  })

  test('only the exact switch asks for recovery alone', () => {
    for (const [value, recoverOnly] of [
      ['1', true],
      ['0', false],
      ['true', false],
    ] as const) {
      const env = { ...SCRIPTED, INTAKE_AGENT_RECOVER_ONLY: value }
      assert.strictEqual(readSessionWorkerConfig(env).recoverOnly, recoverOnly)
    }
  })

  for (const [name, env, code] of [
    [
      'no channel secret',
      { ...SCRIPTED, INTAKE_PROCESSING_CHANNEL_SECRET: '' },
      'session_agent_configuration_required',
    ],
    [
      'a pairing for a host profile',
      { ...SCRIPTED, INTAKE_VM_PAIR: '/pairing', INTAKE_VM_PORT: '14313' },
      'session_agent_configuration_required',
    ],
    [
      'a VM profile without a pairing',
      { ...PAIRED, INTAKE_VM_PAIR: undefined },
      'session_agent_configuration_required',
    ],
    [
      'a port out of range',
      { ...PAIRED, INTAKE_VM_PORT: '65536' },
      'session_agent_configuration_required',
    ],
    [
      'a tool worker without its protected origins',
      { ...PAIRED, INTAKE_AGENT_PROTECTED_ORIGINS: undefined },
      'session_agent_configuration_required',
    ],
    [
      'no scheduler database',
      { ...SCRIPTED, INTAKE_AGENT_SCHEDULER_DATABASE_URL: undefined },
      'agent_database_required',
    ],
    [
      'a remote scheduler database',
      { ...SCRIPTED, INTAKE_AGENT_SCHEDULER_DATABASE_URL: 'postgresql://s@db.test:5432/s' },
      'local_agent_database_required',
    ],
    [
      'no agent database',
      { ...SCRIPTED, INTAKE_AGENT_DATABASE_URL: undefined },
      'agent_database_required',
    ],
    [
      'a relative state root',
      { ...SCRIPTED, INTAKE_AGENT_STATE_ROOT: 'state' },
      'private_agent_state_required',
    ],
  ] as const) {
    test(`${name} is refused`, () => {
      expect(() => readSessionWorkerConfig(env)).toThrow(code)
    })
  }

  test('with several settings invalid, the first one read is reported', () => {
    const invalid: [setting: string, value: string | undefined, code: string][] = [
      ['INTAKE_ORIGIN', 'http://inventory.test', 'loopback_origin_required'],
      ['INTAKE_PROCESSING_PROFILE', 'unknown/1', 'unsupported_processing_profile'],
      ['INTAKE_PROCESSING_CHANNEL_SECRET', '', 'session_agent_configuration_required'],
      // Refused by the same code as the secret, so only its place before the rest is shown.
      ['INTAKE_VM_PAIR', '/pairing', 'session_agent_configuration_required'],
      ['INTAKE_AGENT_SCHEDULER_DATABASE_URL', 'nonsense', 'local_agent_database_required'],
      ['INTAKE_AGENT_STATE_ROOT', undefined, 'private_agent_state_required'],
      ['INTAKE_AGENT_DATABASE_URL', undefined, 'agent_database_required'],
    ]
    for (let first = 0; first < invalid.length; first += 1) {
      const later = invalid.slice(first).map(([setting, value]) => [setting, value])
      const env = { ...SCRIPTED, ...Object.fromEntries(later) }
      expect(() => readSessionWorkerConfig(env)).toThrow(invalid[first][2])
    }
  })
})
