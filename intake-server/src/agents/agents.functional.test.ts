import { useSystemClock } from '#test/support/clocks.ts'
import { AgentChild } from './child/child.ts'
import { assert, expect, test, describe } from 'vitest'
import { mkdtemp, readFile, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { validate } from '@invimport/contracts'
import { agentEnvironment, nativeAgentHost } from '#/agents/environment.ts'
import { unsavedAgentSettings } from '#/agents/settings.service.ts'

useSystemClock()

describe('agents', () => {
  async function fixture() {
    const root = await mkdtemp(join(tmpdir(), 'native-agent-test-'))
    await mkdir(join(root, 'codex'), { mode: 0o700 })
    await mkdir(join(root, 'codex-api'), { mode: 0o700 })
    const executable = join(root, 'provider.cjs')
    const code = await readFile(
      new URL('../../tests/fixtures/native-agent.cjs', import.meta.url),
      'utf8',
    )
    await writeFile(executable, '#!/usr/bin/env node\n' + code, { mode: 0o700 })
    return nativeAgentHost({
      PATH: process.env.PATH,
      HOME: root,
      USER: process.env.USER,
      INTAKE_AGENT_STATE_ROOT: root,
      INTAKE_CODEX_EXECUTABLE: executable,
      INTAKE_CLAUDE_EXECUTABLE: executable,
      OPENAI_API_KEY: 'synthetic-openai',
      ANTHROPIC_API_KEY: 'synthetic-claude',
    })
  }

  test('authentication environment never inherits an application key, provider token, proxy or alternate endpoint', async () => {
    const host = await fixture()
    host.env.INTAKE_DEV_API_KEY = 'synthetic-inventory'
    host.env.ANTHROPIC_AUTH_TOKEN = 'synthetic-token'
    host.env.CLAUDE_CODE_OAUTH_TOKEN = 'synthetic-oauth'
    host.env.HTTPS_PROXY = 'http://untrusted.invalid'
    host.env.OPENAI_BASE_URL = 'http://untrusted.invalid'
    for (const provider of ['codex', 'claude'] as const) {
      const subscription = agentEnvironment(
        host,
        { provider, authentication: 'subscription', model: 'test' },
        host.stateRoot,
      )
      assert.strictEqual(subscription.OPENAI_API_KEY, undefined)
      assert.strictEqual(subscription.ANTHROPIC_API_KEY, undefined)
      for (const name of [
        'INTAKE_DEV_API_KEY',
        'ANTHROPIC_AUTH_TOKEN',
        'CLAUDE_CODE_OAUTH_TOKEN',
        'HTTPS_PROXY',
        'OPENAI_BASE_URL',
      ]) {
        assert.strictEqual(subscription[name], undefined)
      }
    }
  })

  test('unsaved settings keep their default models now the pickers read the providers’ lists', () => {
    const { providers } = unsavedAgentSettings()
    assert.strictEqual(providers.claude.default_model, 'sonnet')
    assert.strictEqual(providers.codex.default_model, 'gpt-6.1-sol')
  })

  test('settings contracts refuse credentials and missing models', () => {
    validate('AgentSettings', unsavedAgentSettings())
    const { revision, ...fields } = unsavedAgentSettings()
    const update = { ...fields, page_save: 1, expected_revision: revision, save_id: randomUUID() }
    validate('AgentSettingsUpdate', update)
    assert.throws(() =>
      validate('AgentSettingsUpdate', {
        ...update,
        providers: {
          ...update.providers,
          claude: { ...update.providers.claude, api_key: 'private' },
        },
      }),
    )
    assert.throws(() =>
      validate('AgentSettingsUpdate', { ...update, part_description_style: 'x'.repeat(501) }),
    )
    assert.throws(() =>
      validate('AgentSelection', {
        provider: 'claude',
        authentication: 'subscription',
        model: 'sonnet',
        api_key: 'private',
      }),
    )
  })

  test('cancellation interrupts a backpressured stdin write and reaps before returning', async () => {
    const host = await fixture()
    const controller = new AbortController()
    const child = new AgentChild(
      host.claudeExecutable,
      [],
      host.stateRoot,
      agentEnvironment(
        host,
        { provider: 'claude', authentication: 'api_key', model: 'test' },
        host.stateRoot,
      ),
      controller.signal,
    )
    const writing = expect(child.send({ text: 'x'.repeat(2 * 1024 * 1024) })).rejects.toThrow()
    await delay(200)
    controller.abort()
    await writing
    await child.close()
  })
})
