import { assert, describe, test } from 'vitest'
import { claudeBareMode, requireClaudeKeySource } from '#/agents/session/claude-auth.ts'

describe('claude-auth', () => {
  test('only an API-key session outside a guest tool session uses bare mode', () => {
    const key = { provider: 'claude', authentication: 'api_key', model: 'test' } as const
    const subscription = { ...key, authentication: 'subscription' } as const
    assert.strictEqual(claudeBareMode(key, false), true)
    assert.strictEqual(claudeBareMode(key, true), false)
    assert.strictEqual(claudeBareMode(subscription, false), false)
    assert.strictEqual(claudeBareMode(subscription, true), false)
  })

  test('an API-key session must report its key as the source; a subscription is not checked', () => {
    const key = { provider: 'claude', authentication: 'api_key', model: 'test' } as const
    requireClaudeKeySource(key, { apiKeySource: 'ANTHROPIC_API_KEY' })
    for (const apiKeySource of [undefined, 'none', 'apiKeyHelper', 'ANTHROPIC_AUTH_TOKEN']) {
      assert.throws(() => requireClaudeKeySource(key, { apiKeySource }), /agent_policy_refused/)
    }
    requireClaudeKeySource({ ...key, authentication: 'subscription' }, { apiKeySource: 'none' })
  })
})
