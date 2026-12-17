import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import { nativeAgentHost, agentEnvironment } from '#/agents/environment.ts'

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
    assert.strictEqual(agentEnvironment(host, selection, '/tmp').CLAUDE_CODE_OAUTH_TOKEN, undefined)
    host.guestClaudeToken = 'configured'
    const child = agentEnvironment(host, selection, '/tmp')
    assert.strictEqual(child.CLAUDE_CODE_OAUTH_TOKEN, 'configured')
    assert.strictEqual(child.ANTHROPIC_API_KEY, undefined)
    for (const other of [
      { ...selection, authentication: 'api_key' },
      { ...selection, provider: 'codex' },
    ] as const) {
      assert.strictEqual(agentEnvironment(host, other, '/tmp').CLAUDE_CODE_OAUTH_TOKEN, undefined)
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
      assert.strictEqual(agentEnvironment(host, selection, '/tmp')[name], 'ambient')
      host.guest = true
      assert.throws(() => agentEnvironment(host, selection, '/tmp'))
      host.guestKey = { provider, key: 'mounted' }
      const env = agentEnvironment(host, selection, '/tmp')
      assert.strictEqual(env[name], 'mounted')
      assert.strictEqual(env.HTTPS_PROXY, 'http://127.0.0.1:14316')
      assert.strictEqual(
        env[provider === 'claude' ? 'OPENAI_API_KEY' : 'ANTHROPIC_API_KEY'],
        undefined,
      )
      if (provider === 'codex') assert.strictEqual(env.CODEX_HOME, '/run/codex-api')
      assert.throws(() =>
        agentEnvironment(
          host,
          { ...selection, provider: provider === 'claude' ? 'codex' : 'claude' },
          '/tmp',
        ),
      )
      assert.strictEqual(
        agentEnvironment(host, { ...selection, authentication: 'subscription' }, '/tmp')[name],
        undefined,
      )
    })
  }
})
