import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentSelectionDto } from '@invimport/contracts'
import { afterEach, assert, beforeEach, describe, test, vi } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import type { NativeAgentHost } from '#/agents/environment.ts'
import type { SessionTurn } from '#/agents/session/session-adapters.ts'
import type { SessionDriverContext } from '#/agents/session/session-runner.service.ts'
import { AcceptedDeliveries, nativeTurn } from './native-turn.ts'

useSystemClock()

/** The CLI's driver and the tool server; `shared-vm-lanes.functional.test.ts` runs the real ones. */
const guest = vi.hoisted(() => ({
  host: undefined as unknown,
  drive: async (_turn: unknown): Promise<void> => undefined,
  proxy: [] as string[],
  key: undefined as string | undefined,
}))
vi.mock('#/agents/session/turn/turn-runtime.ts', () => ({
  nativeDriver: (host: unknown) => {
    guest.host = host
    return async (turn: unknown) => guest.drive(turn)
  },
}))
vi.mock('#/agents/shared-vm/mcp-proxy.ts', () => ({
  startMcpProxy: async (_request: unknown, _tools: unknown, _delivery: unknown, key?: string) => {
    guest.key = key
    return {
      capability: 'capability',
      toolUrl: 'http://127.0.0.1:1/mcp',
      flush: async () => guest.proxy.push('flush'),
      close: async () => guest.proxy.push('close'),
    }
  },
}))

describe('a turn inside the guest', () => {
  let root = ''
  let sent: Record<string, unknown>[] = []

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'native-turn-'))
    // The turn container mounts it before the turn starts.
    await mkdir(join(root, 'home/node/.claude'), { recursive: true })
    sent = []
    Object.assign(guest, {
      host: undefined,
      drive: async () => undefined,
      proxy: [],
      key: undefined,
    })
  })
  afterEach(async () => {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })

  /** A credential file as the turn keeper mounts it, under the guest's root. */
  async function mount(directory: string, secret: string) {
    await mkdir(join(root, directory), { recursive: true })
    await writeFile(join(root, directory, 'secret'), secret)
  }

  const apiKey: AgentSelectionDto = {
    provider: 'claude',
    authentication: 'api_key',
    model: 'claude-opus-5',
  }

  const run = (agent: AgentSelectionDto | undefined, reply: Record<string, unknown> = {}) =>
    nativeTurn(
      { manifest: { agent } } as unknown as SessionDriverContext,
      { text: 'Begin.', instructions: '', tools: [] },
      async (body) => {
        sent.push(body)
        return reply
      },
      false,
      'file',
      root,
    )

  const refusal = async (work: Promise<void>) => {
    const error = await work.catch((caught: Error & { code?: string }) => caught)

    return error?.code ?? error?.message
  }

  test('a turn with no chosen agent never starts', async () => {
    assert.strictEqual(await refusal(run(undefined)), 'missing_agent_selection')
    assert.isUndefined(guest.host)
  })

  test('an API key turn runs with the mounted key, which its tool server is told to refuse', async () => {
    vi.stubEnv('INTAKE_VM_API_KEY_PROVIDER', 'claude')
    await mount('run/api-key', 'mounted-key-value')
    await run(apiKey)
    assert.deepEqual((guest.host as NativeAgentHost).guestKey, {
      provider: 'claude',
      key: 'mounted-key-value',
    })
    assert.strictEqual(guest.key, 'mounted-key-value')
  })

  test('without its mounted credential a turn asks for sign-in and starts nothing', async () => {
    vi.stubEnv('INTAKE_VM_API_KEY_PROVIDER', 'claude')
    vi.stubEnv('INTAKE_VM_CLAUDE_SUBSCRIPTION', '1')
    const subscription = { ...apiKey, authentication: 'subscription' } as const
    for (const agent of [apiKey, subscription]) {
      assert.strictEqual(await refusal(run(agent)), 'agent_login_required')
    }
    assert.isUndefined(guest.host)
    assert.isEmpty(guest.proxy)
  })

  test('a subscription turn uses its mounted token only where the VM allows it', async () => {
    const subscription = { ...apiKey, authentication: 'subscription' } as const
    await mount('run/claude-token', 'mounted-token')
    vi.stubEnv('INTAKE_VM_CLAUDE_SUBSCRIPTION', '')
    assert.strictEqual(await refusal(run(subscription)), 'agent_login_required')
    vi.stubEnv('INTAKE_VM_CLAUDE_SUBSCRIPTION', '1')
    await run(subscription)
    assert.strictEqual((guest.host as NativeAgentHost).guestClaudeToken, 'mounted-token')
  })

  test('what the turn did is told to its supervisor, the accepted messages last', async () => {
    guest.drive = async (given) => {
      const turn = given as SessionTurn
      await turn.onStarted({ providerSessionId: 'session', actualModel: 'claude-opus-5' })
      await turn.onEffortSent('high')
      turn.onCliVersion?.('2.1.0')
      const item = await turn.nextDelivery()
      turn.onDelivered(item!.seq)
    }
    await run(apiKey, { text: 'One more photo.', seq: '7' })
    assert.deepEqual(sent, [
      { provider: { providerSessionId: 'session', actualModel: 'claude-opus-5' } },
      { sentEffort: 'high' },
      { nextDelivery: true },
      { progress: true, version: '2.1.0', delivered: ['7'] },
    ])
    assert.deepEqual(guest.proxy, ['flush', 'close'])
  })

  test('a turn that fails reports no end, and still closes its tool server', async () => {
    guest.drive = async () => Promise.reject(new Error('cli_lost'))
    assert.strictEqual(await refusal(run(apiKey)), 'cli_lost')
    assert.isEmpty(sent)
    assert.deepEqual(guest.proxy, ['close'])
  })

  test('accepted messages are reported once each, and none as nothing', () => {
    const accepted = new AcceptedDeliveries()
    assert.isUndefined(accepted.report())
    for (const seq of [3n, 1n, 3n]) {
      accepted.accept(seq)
    }
    assert.deepEqual(accepted.report(), ['3', '1'])
  })
})
