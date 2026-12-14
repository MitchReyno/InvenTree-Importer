import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nativeAgentHost, agentEnvironment } from '#/agents/environment.ts'
import { describe } from 'node:test'

describe('environment', () => {
  test('only an explicitly selected guest Claude subscription gets the setup token', () => {
    const host = nativeAgentHost({
      INTAKE_AGENT_STATE_ROOT: '/private-agent',
      CLAUDE_CODE_OAUTH_TOKEN: 'ambient',
      OPENAI_API_KEY: 'openai',
      ANTHROPIC_API_KEY: 'anthropic',
    })
    const selection = {
      provider: 'claude',
      authentication: 'subscription',
      model: 'haiku',
    } as const
    assert.equal(agentEnvironment(host, selection, '/tmp').CLAUDE_CODE_OAUTH_TOKEN, undefined)
    host.guestClaudeToken = 'configured'
    const child = agentEnvironment(host, selection, '/tmp')
    assert.equal(child.CLAUDE_CODE_OAUTH_TOKEN, 'configured')
    assert.equal(child.ANTHROPIC_API_KEY, undefined)
    for (const other of [
      { ...selection, authentication: 'api_key' },
      { ...selection, provider: 'codex' },
    ] as const) {
      assert.equal(agentEnvironment(host, other, '/tmp').CLAUDE_CODE_OAUTH_TOKEN, undefined)
    }
  })
})
