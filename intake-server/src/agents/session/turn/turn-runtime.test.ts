import type { ProcessingInputV7Dto } from '@invimport/contracts'
import { assert, beforeEach, describe, test, vi } from 'vitest'
import type { NativeAgentHost } from '#/agents/environment.ts'
import type { SessionTurn } from '#/agents/session/session-adapters.ts'
import type { SessionDriverContext } from '#/agents/session/session-runner.service.ts'
import { nativeDriver } from './turn-runtime.ts'

const ran = vi.hoisted(() => ({
  calls: [] as { cli: string; args: unknown[] }[],
  made: [] as string[],
}))
vi.mock('#/agents/session/session-adapters.ts', () => ({
  runClaudeSession: async (...args: unknown[]) => ran.calls.push({ cli: 'claude', args }),
  runCodexSession: async (...args: unknown[]) => ran.calls.push({ cli: 'codex', args }),
}))
vi.mock('#/agents/environment.ts', () => ({
  agentEnvironment: () => ({ CODEX_HOME: '/state/codex' }),
  privateDirectory: async (path: string) => ran.made.push(path),
}))

describe('running a turn in its provider’s CLI', () => {
  const host = {} as NativeAgentHost
  const turn = { text: 'Begin.' } as SessionTurn
  const context = {
    manifest: { schema_version: 'bench-intake-input/7' },
    cwd: '/work',
    signal: new AbortController().signal,
    sendGate: async (send: () => Promise<void>) => send(),
  } as unknown as SessionDriverContext
  const choose = (provider: 'claude' | 'codex') =>
    ({ provider, authentication: 'api_key', model: 'any' }) as NonNullable<
      ProcessingInputV7Dto['agent']
    >

  beforeEach(() => {
    ran.calls = []
    ran.made = []
  })

  test('a turn runs once, in its own provider’s CLI', async () => {
    for (const provider of ['claude', 'codex'] as const) {
      Object.assign(ran, { calls: [], made: [] })
      const selection = choose(provider)
      await nativeDriver(host, selection)(turn, context)
      assert.lengthOf(ran.calls, 1)
      const [{ cli, args }] = ran.calls
      assert.strictEqual(cli, provider)
      assert.deepEqual(args.slice(0, 2), [host, selection])
      assert.strictEqual(args[3], '/work')
      assert.strictEqual(args[5], context.signal)
      assert.deepEqual(ran.made, provider === 'codex' ? ['/state/codex'] : [])
    }
  })

  test('the turn can’t send its opening without the runner’s last check', async () => {
    await nativeDriver(host, choose('claude'))(turn, context)
    assert.strictEqual((ran.calls[0].args[2] as SessionTurn).sendGate, context.sendGate)
  })
})
