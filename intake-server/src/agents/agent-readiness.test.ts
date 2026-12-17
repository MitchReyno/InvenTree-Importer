import { assert } from '@invimport/test-kit/assert'
import { describe, test } from 'vitest'
import { unsavedAgentSettings } from './settings.service.ts'
import { projectReadiness, type CredentialFailure } from './agent-readiness.service.ts'

const provider = 'claude'
const subscription = {
  provider,
  authentication: 'subscription',
  version_id: 'a'.repeat(32),
  selected: true,
} as const
const key = { ...subscription, authentication: 'api_key', version_id: 'b'.repeat(32) } as const

describe('agent-readiness', () => {
  test('readiness uses only known facts for the selected method and version', () => {
    const settings = unsavedAgentSettings()
    settings.providers.claude.enabled = true
    settings.default_provider = provider
    const project = (...failures: CredentialFailure[]) =>
      projectReadiness(settings, [subscription, key], failures)
    const refused = { ...subscription, reason: 'turn_refused' } as const
    assert.deepEqual(project(), { state: 'ready' })
    assert.deepEqual(project({ ...refused, version_id: null }), { state: 'ready' })
    assert.deepEqual(project({ ...refused, version_id: key.version_id }), { state: 'ready' })
    assert.deepEqual(project(refused), {
      state: 'no_provider_can_run',
      reasons: { claude: 'turn_refused', codex: 'off' },
    })
    settings.providers.codex.enabled = true
    for (const reason of ['missing', 'signed_out', 'refused', 'turn_refused'] as const) {
      assert.deepEqual(project({ ...subscription, reason }), {
        state: 'default_cannot_run',
        provider,
        reason,
      })
    }
    settings.providers.claude.authentication = 'api_key'
    assert.deepEqual(project(refused), { state: 'ready' })
    assert.deepEqual(project({ ...key, reason: 'refused' }), {
      state: 'default_cannot_run',
      provider,
      reason: 'refused',
    })
    assert.deepEqual(projectReadiness(settings, [{ ...key, version_id: null }], []), {
      state: 'default_cannot_run',
      provider,
      reason: 'missing',
    })
    assert.deepEqual(
      projectReadiness(
        settings,
        [{ ...key, version_id: 'c'.repeat(32) }],
        [{ ...key, reason: 'turn_refused' }],
      ),
      { state: 'ready' },
    )
  })
})
