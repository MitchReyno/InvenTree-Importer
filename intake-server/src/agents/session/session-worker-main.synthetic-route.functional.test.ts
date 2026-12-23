import { assert, describe, test } from 'vitest'
import { ownedResources } from '@invimport/test-kit/owned'
import { refusedStartup } from '#test/support/refused-startup.ts'

const WORKER = 'src/agents/session/session-worker-main.ts'

const SCRIPTED = {
  INTAKE_PROCESSING_PROFILE: 'synthetic-session/1',
  INTAKE_PROCESSING_CHANNEL_SECRET: 'disposable-synthetic-channel-secret',
}

describe('session-worker-synthetic-route', () => {
  test('the worker refuses the bridge route', { timeout: 40_000 }, async (t) => {
    const { code, output } = await refusedStartup(ownedResources(t), WORKER, {
      ...SCRIPTED,
      INTAKE_SYNTHETIC_ROUTE: 'bridge',
    })
    assert.strictEqual(code, 1, output)
    assert.include(output, 'unsupported_synthetic_route')
  })

  test('the worker refuses a VM pairing for scripted agents', { timeout: 40_000 }, async (t) => {
    const { code, output } = await refusedStartup(ownedResources(t), WORKER, {
      ...SCRIPTED,
      INTAKE_VM_PAIR: '/unused-pairing',
      INTAKE_VM_PORT: '14313',
    })
    assert.strictEqual(code, 1, output)
    assert.include(output, 'session_agent_configuration_required')
  })
})
