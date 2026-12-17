import { assert } from '@invimport/test-kit/assert'
import { describe, test } from 'vitest'
import {
  checkAgentSettingsPage,
  STEP_INSTRUCTIONS_MAX_CHARACTERS,
  type CredentialFacts,
} from '@invimport/contracts'
import { singleProvider } from '#test/support/agent-settings.ts'

describe('agent-page', () => {
  const facts: CredentialFacts = { presence: () => 'unknown', hold: () => 'invalid' }
  function page() {
    return singleProvider({
      expected_revision: '0',
      selection: { provider: 'claude', authentication: 'subscription', model: 'sonnet' },
    })
  }
  test('collects provider, stage and text errors, counting characters as the editor does', () => {
    const input = page()
    input.default_provider = 'codex'
    input.providers.claude.default_model = 'bad model'
    input.stage_selections.images = { provider: 'codex', model: 'bad model' }
    input.stage_instructions.examine = '🧩'.repeat(STEP_INSTRUCTIONS_MAX_CHARACTERS)
    input.stage_instructions.images = 'a'.repeat(STEP_INSTRUCTIONS_MAX_CHARACTERS + 1)
    input.stage_instructions.research = '\u0000'
    input.new_batch_instructions = 'a'.repeat(8193)
    input.part_description_style = 'b'.repeat(501)
    assert.deepEqual(checkAgentSettingsPage(input, facts), [
      { field: 'providers.claude.default_model', code: 'invalid_model' },
      { field: 'default_provider', code: 'provider_off' },
      { field: 'stage_selections.images', code: 'provider_off' },
      { field: 'stage_selections.images', code: 'invalid_model' },
      { field: 'stage_instructions.research', code: 'invalid_text' },
      { field: 'stage_instructions.images', code: 'invalid_text' },
      { field: 'new_batch_instructions', code: 'invalid_text' },
      { field: 'part_description_style', code: 'invalid_text' },
    ])
  })
  test('unknown permits save, removal counts as absent and a valid hold supplies the selected method', () => {
    const input = page()
    assert.deepEqual(checkAgentSettingsPage(input, facts), [])
    input.credentials = { claude: { subscription: { remove: true } } }
    assert.deepEqual(checkAgentSettingsPage(input, facts), [
      { field: 'credentials.claude.subscription', code: 'missing_credential' },
    ])
    input.credentials = { claude: { subscription: { hold_id: 'a'.repeat(32) } } }
    assert.deepEqual(
      checkAgentSettingsPage(input, { presence: () => 'missing', hold: () => 'held' }),
      [],
    )
    input.providers.claude.enabled = false
    input.default_provider = null
    assert.deepEqual(checkAgentSettingsPage(input, facts), [
      { field: 'providers', code: 'no_provider' },
      { field: 'credentials.claude.subscription', code: 'invalid_hold' },
    ])
  })
})
