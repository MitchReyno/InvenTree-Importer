import { useSystemClock } from '#test/support/clocks.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nativeAgentHost, agentEnvironment } from '#/agents/environment.ts'
import { describe } from 'node:test'

useSystemClock()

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

  for (const provider of ['claude', 'codex'] as const) {
    test(provider + ' guest accepts only its mounted key and forwards its loopback proxy', () => {
      const host = nativeAgentHost({
        INTAKE_AGENT_STATE_ROOT: '/private-agent',
        OPENAI_API_KEY: 'ambient',
        ANTHROPIC_API_KEY: 'ambient',
      })
      const selection = { provider, authentication: 'api_key', model: 'test' } as const
      const name = provider === 'claude' ? 'ANTHROPIC_API_KEY' : 'OPENAI_API_KEY'
      assert.equal(agentEnvironment(host, selection, '/tmp')[name], 'ambient')
      host.guest = true
      assert.throws(() => agentEnvironment(host, selection, '/tmp'))
      host.guestKey = { provider, key: 'mounted' }
      const env = agentEnvironment(host, selection, '/tmp')
      assert.equal(env[name], 'mounted')
      assert.equal(env.HTTPS_PROXY, 'http://127.0.0.1:14316')
      assert.equal(env[provider === 'claude' ? 'OPENAI_API_KEY' : 'ANTHROPIC_API_KEY'], undefined)
      if (provider === 'codex') assert.equal(env.CODEX_HOME, '/run/codex-api')
      assert.throws(() =>
        agentEnvironment(
          host,
          { ...selection, provider: provider === 'claude' ? 'codex' : 'claude' },
          '/tmp',
        ),
      )
      assert.equal(
        agentEnvironment(host, { ...selection, authentication: 'subscription' }, '/tmp')[name],
        undefined,
      )
    })
  }
})
