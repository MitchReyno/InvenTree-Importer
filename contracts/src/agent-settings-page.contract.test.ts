import { assert, describe, test } from 'vitest'
import { checkAgentSettingsPage, type CredentialFacts } from './agent-settings-page.ts'
import { AGENT_TEXT_LIMITS, type AgentSettingsUpdateDto } from './agents.ts'
import { validate } from './index.ts'
import { STEP_INSTRUCTIONS_MAX_CHARACTERS } from './step-instructions.ts'
import { testId } from './testing/ids.ts'

const HOLD = 'a'.repeat(32)
/** Every credential is saved, and every hold still stands. */
const PRESENT: CredentialFacts = { presence: () => 'present', hold: () => 'held' }

/** A page with Claude on by its subscription and Codex off, which saves. */
const PAGE: AgentSettingsUpdateDto = {
  page_save: 1,
  save_id: testId('5', 1),
  expected_revision: '0',
  providers: {
    claude: { enabled: true, authentication: 'subscription', default_model: 'claude-opus-5' },
    codex: { enabled: false, authentication: 'subscription', default_model: 'gpt-6.1-sol' },
  },
  default_provider: 'claude',
  stage_selections: {},
  stage_instructions: {},
  session_concurrency: 3,
  lots_per_session: { research: 5, images: 8 },
  new_batch_instructions: '',
  part_description_style: '',
  auto_tags_default: false,
  low_confidence: 'provisional',
  important_fields: ['quantity'],
  web: { public_pages: true, prefer_datasheets: true },
}
const claude = (change: object) => ({
  providers: { ...PAGE.providers, claude: { ...PAGE.providers.claude, ...change } },
})

/** The problems of a page the server would take off the wire, each as `field: code`. */
function problems(change: object = {}, facts: Partial<CredentialFacts> = {}) {
  const page = { ...PAGE, ...change }
  validate('AgentSettingsUpdate', page)
  return checkAgentSettingsPage(page, { ...PRESENT, ...facts }).map(
    ({ code, field }) => `${field}: ${code}`,
  )
}

describe('agent-settings-page', () => {
  test('a page with nothing wrong has no problems', () => {
    assert.deepEqual(problems(), [])
    assert.deepEqual(
      problems({ stage_selections: { research: { provider: 'claude', model: 'claude-opus-5' } } }),
      [],
    )
  })

  test('some provider must be on, and the default one of them', () => {
    const off = claude({ enabled: false })

    assert.deepEqual(problems({ ...off, default_provider: null }), ['providers: no_provider'])
    assert.deepEqual(problems(off), ['providers: no_provider', 'default_provider: provider_off'])
    assert.deepEqual(problems({ default_provider: 'codex' }), ['default_provider: provider_off'])
    assert.deepEqual(problems({ default_provider: null }), ['default_provider: provider_off'])
  })

  describe('credentials', () => {
    const missing: Partial<CredentialFacts> = { presence: () => 'missing' }
    const subscription = (choice: object) => ({ credentials: { claude: { subscription: choice } } })
    const lacking = ['credentials.claude.subscription: missing_credential']

    test('one in use must be there; one that could not be read is not called missing', () => {
      assert.deepEqual(problems({}, missing), lacking)
      assert.deepEqual(problems({}, { presence: () => 'unknown' }), [])
      assert.deepEqual(problems(subscription({ remove: true })), lacking)
    })

    test('one not in use may be missing or removed', () => {
      const facts: Partial<CredentialFacts> = {
        presence: (provider, method) =>
          provider === 'claude' && method === 'subscription' ? 'present' : 'missing',
      }

      assert.deepEqual(
        problems({ credentials: { claude: { api_key: { remove: true } } } }, facts),
        [],
      )
    })

    test('a checked one stands in for a missing one while its hold lasts', () => {
      const change = subscription({ hold_id: HOLD })

      assert.deepEqual(problems(change, missing), [])
      assert.deepEqual(problems(change, { hold: () => 'expired' }), [
        'credentials.claude.subscription: expired_hold',
      ])
      assert.deepEqual(problems(change, { hold: () => 'invalid' }), [
        'credentials.claude.subscription: invalid_hold',
      ])
    })

    test('is asked about by its own provider, method and hold', () => {
      const asked: unknown[] = []
      const hold: CredentialFacts['hold'] = (...facts) => {
        asked.push(facts)
        return 'held'
      }

      problems({ credentials: { codex: { api_key: { hold_id: HOLD } } } }, { hold })

      assert.deepEqual(asked, [['codex', 'api_key', HOLD]])
    })
  })

  describe('models', () => {
    test('a provider that is on needs a model’s ID; one that is off only readable text', () => {
      const wrong = ['providers.claude.default_model: invalid_model']

      assert.deepEqual(problems(claude({ default_model: 'org/claude-opus-5:beta' })), [])
      for (const default_model of ['two words', '-opus', 'opus\u0000']) {
        assert.deepEqual(problems(claude({ default_model })), wrong, default_model)
      }
      const codex = (default_model: string) => ({
        providers: { ...PAGE.providers, codex: { ...PAGE.providers.codex, default_model } },
      })
      assert.deepEqual(problems(codex('two words')), [])
      assert.deepEqual(problems(codex('gpt\ud800')), [
        'providers.codex.default_model: invalid_model',
      ])
    })

    test('a step’s own choice needs its provider on, and a model’s ID', () => {
      const research = (provider: string, model: string) =>
        problems({ stage_selections: { research: { provider, model } } })

      assert.deepEqual(research('codex', 'gpt-6.1-sol'), [
        'stage_selections.research: provider_off',
      ])
      assert.deepEqual(research('claude', 'two words'), [
        'stage_selections.research: invalid_model',
      ])
    })
  })

  test('texts are counted in characters, not UTF-16 units, and must be readable', () => {
    const step = (examine: string) => problems({ stage_instructions: { examine } })
    const style = (part_description_style: string) => problems({ part_description_style })
    const wrong = ['stage_instructions.examine: invalid_text']

    assert.deepEqual(step('😀'.repeat(STEP_INSTRUCTIONS_MAX_CHARACTERS)), [])
    assert.deepEqual(step('a'.repeat(STEP_INSTRUCTIONS_MAX_CHARACTERS + 1)), wrong)
    assert.deepEqual(step('a\u0000'), wrong)
    assert.deepEqual(step('a\ud800'), wrong)
    assert.deepEqual(style('😀'.repeat(AGENT_TEXT_LIMITS.part_description_style)), [])
    assert.deepEqual(style('a\u0000'), ['part_description_style: invalid_text'])
    assert.deepEqual(problems({ new_batch_instructions: 'a\ud800' }), [
      'new_batch_instructions: invalid_text',
    ])
  })
})
