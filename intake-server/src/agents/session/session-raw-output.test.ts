import { assert, describe, test } from 'vitest'
import type { AgentSelectionDto } from '@invimport/contracts'
import { useSystemClock } from '#test/support/clocks.ts'
import { clock } from '#/time/clock.ts'
import { agentEnvironment, type NativeAgentHost } from '#/agents/environment.ts'
import { rawOutputCutoff } from '#/agents/raw-output/raw-output.ts'
import { rawOutputRoute, sessionRawOutputRecorder } from './session-raw-output.ts'

useSystemClock()

describe('session-raw-output', () => {
  /** Inert, and without the `sk-ant-` shape, so only the value the recorder was given finds it. */
  const CREDENTIAL = 'started-with-canary-5b0f2c9e71d4'
  const CAPABILITY = 'tool-canary-0a1b2c3d4e5f'

  const host: NativeAgentHost = {
    claudeExecutable: 'c',
    codexExecutable: 'x',
    stateRoot: '/s',
    env: { ANTHROPIC_API_KEY: CREDENTIAL, OPENAI_API_KEY: CREDENTIAL },
  }
  const guest: NativeAgentHost = { ...host, env: {}, guest: true }

  const selection = (
    provider: 'claude' | 'codex',
    authentication: 'api_key' | 'subscription',
  ): AgentSelectionDto => ({ provider, authentication, model: 'm' })

  /** The record of a turn that prints its credential, with the environment its CLI is given. */
  async function printed(on: NativeAgentHost, chosen: AgentSelectionDto) {
    const env = { ...agentEnvironment(on, chosen, '/tmp'), INTAKE_TOOL_CAPABILITY: CAPABILITY }
    const recorder = sessionRawOutputRecorder(on, chosen, env, {
      variable: 'INTAKE_TOOL_CAPABILITY',
      value: CAPABILITY,
    })
    const text = `credential ${CREDENTIAL} capability ${CAPABILITY}`
    const line = Buffer.from(JSON.stringify({ type: 'system', subtype: 'status', text }))
    recorder.providerStarted()
    if (chosen.provider === 'claude') {
      recorder.stdoutChunk(line.length + 1)
      recorder.stdoutLine(line, undefined)
    }
    recorder.stderrChunk(Buffer.from(`${text}\n`), true)
    const record = await recorder.finalize(
      new AbortController().signal,
      rawOutputCutoff(clock.now() + 60_000),
    )
    assert.ok(record)
    assert.isFalse(JSON.stringify(record).includes(CREDENTIAL))
    return record
  }

  for (const { route, on, chosen, label } of [
    {
      route: 'a Claude VM tool turn on a subscription',
      on: { ...guest, guestTools: true, guestClaudeToken: CREDENTIAL },
      chosen: selection('claude', 'subscription'),
      label: 'CLAUDE_CODE_OAUTH_TOKEN',
    },
    {
      route: 'a Claude VM plain turn on a subscription',
      on: { ...guest, guestTools: false, guestClaudeToken: CREDENTIAL },
      chosen: selection('claude', 'subscription'),
      label: 'CLAUDE_CODE_OAUTH_TOKEN',
    },
    {
      route: 'a Claude VM turn on an API key',
      on: { ...guest, guestKey: { provider: 'claude' as const, key: CREDENTIAL } },
      chosen: selection('claude', 'api_key'),
      label: 'ANTHROPIC_API_KEY',
    },
    {
      route: 'a Claude host turn on an API key',
      on: host,
      chosen: selection('claude', 'api_key'),
      label: 'ANTHROPIC_API_KEY',
    },
    {
      route: 'a Codex VM turn on an API key',
      on: { ...guest, guestKey: { provider: 'codex' as const, key: CREDENTIAL } },
      chosen: selection('codex', 'api_key'),
      label: 'OPENAI_API_KEY',
    },
    {
      route: 'a Codex host turn on an API key',
      on: host,
      chosen: selection('codex', 'api_key'),
      label: 'OPENAI_API_KEY',
    },
  ]) {
    test(`${route} redacts the credential it started with by value`, async () => {
      const record = await printed(on, chosen)
      const redacted = `credential [redacted: ${label}] capability [redacted: INTAKE_TOOL_CAPABILITY]`
      assert.strictEqual(record.stderr.text, `${redacted}\n`)
      if (chosen.provider === 'claude') {
        assert.strictEqual(JSON.parse(record.stdout.text).text, redacted)
      }
      assert.strictEqual(record.incomplete, false)
      assert.strictEqual(record.withheld, undefined)
    })
  }

  for (const { route, on, chosen } of [
    { route: 'a Claude host', on: host, chosen: selection('claude', 'subscription') },
    { route: 'a Codex host', on: host, chosen: selection('codex', 'subscription') },
    {
      route: 'a Codex VM',
      on: { ...guest, guestCodexSubscription: true },
      chosen: selection('codex', 'subscription'),
    },
    {
      // A Claude token never opens another provider's route.
      route: 'a Codex VM holding a Claude token',
      on: { ...guest, guestClaudeToken: CREDENTIAL },
      chosen: selection('codex', 'subscription'),
    },
  ]) {
    test(`${route} subscription turn keeps totals only`, async () => {
      assert.deepEqual(rawOutputRoute(on, chosen), { kind: 'withheld' })
      const record = await printed(on, chosen)
      assert.strictEqual(record.withheld, 'credentials_unestablished')
      assert.strictEqual(record.stdout.text + record.stderr.text, '')
      assert.isAbove(record.stderr.bytes_read, 0)
    })
  }
})
