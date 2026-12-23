import { assert, describe, expect, test } from 'vitest'
import type { AgentSelectionDto } from '@invimport/contracts'
import type { SessionTurn } from '#/agents/session/session-adapters.ts'
import { openClaudeTurn, openCodexTurn, withSendGate } from './opening.ts'

describe('turn-opening', () => {
  const STARTED = { providerSessionId: 'thread-1', actualModel: 'model' }

  type Step = 'gate_refused' | 'write' | 'gate_commit_lost' | 'effort' | 'started'

  /** Opens a turn whose `failing` steps throw, and returns what happened in order. */
  async function open(
    provider: 'claude' | 'codex',
    { gated, failing = [], effort = 'high' }: { gated: boolean; failing?: Step[]; effort?: string },
  ) {
    const order: string[] = []

    const step = async (name: Step) => {
      if (failing.includes(name)) {
        throw new Error(`${name}_failed`)
      }
    }

    const turn = {
      onEffortSent: async () => {
        order.push('effort')
        await step('effort')
      },
      onStarted: async () => {
        order.push('started')
        await step('started')
      },
      ...(gated
        ? {
            sendGate: async (send: () => Promise<void>) => {
              await step('gate_refused')
              await send()
              await step('gate_commit_lost')
            },
          }
        : {}),
    } as unknown as SessionTurn
    const selection = { provider, effort: effort || undefined } as AgentSelectionDto

    const send = async () => {
      await step('write')
      order.push('write')
      return 'reply'
    }

    const opened =
      provider === 'claude'
        ? openClaudeTurn(turn, selection, async () => {
            await send()
          })
        : openCodexTurn(turn, selection, STARTED, send)
    const outcome = await opened.then(
      (value) => value ?? 'sent',
      (error: Error) => error.message,
    )
    return { order, outcome }
  }

  for (const [provider, gated, order, outcome] of [
    ['claude', true, ['write', 'effort'], 'sent'],
    ['claude', false, ['write', 'effort'], 'sent'],
    ['codex', true, ['write', 'effort', 'started'], 'reply'],
    ['codex', false, ['started', 'write', 'effort'], 'reply'],
  ] as const) {
    test(`${provider}, ${gated ? 'gated' : 'ungated'}: reports in order`, async () => {
      assert.deepEqual(await open(provider, { gated }), { order: [...order], outcome })
    })
  }

  for (const [provider, order] of [
    ['claude', ['write', 'effort']],
    ['codex', ['write', 'effort', 'started']],
  ] as const) {
    test(`${provider}: a written opening gets every report, whatever fails`, async () => {
      for (const failing of ['gate_commit_lost', 'effort'] as const) {
        assert.deepEqual(await open(provider, { gated: true, failing: [failing] }), {
          order: [...order],
          outcome: `${failing}_failed`,
        })
      }
      // The first failure is the one thrown.
      const both = await open(provider, { gated: true, failing: ['gate_commit_lost', 'effort'] })
      assert.deepEqual(both, { order: [...order], outcome: 'gate_commit_lost_failed' })
    })
  }

  for (const provider of ['claude', 'codex'] as const) {
    test(`${provider}: an opening that was not written gets none`, async () => {
      for (const failing of ['gate_refused', 'write'] as const) {
        assert.deepEqual(await open(provider, { gated: true, failing: [failing] }), {
          order: [],
          outcome: `${failing}_failed`,
        })
      }
    })
  }

  test('an ungated Codex turn whose start is not recorded sends nothing', async () => {
    assert.deepEqual(await open('codex', { gated: false, failing: ['started'] }), {
      order: ['started'],
      outcome: 'started_failed',
    })
  })

  test('a turn on Default reports no effort', async () => {
    assert.deepEqual((await open('claude', { gated: true, effort: '' })).order, ['write'])
  })

  test('only a stage input takes the gate', () => {
    const turn = {} as SessionTurn
    const sendGate = async () => {}
    const at = (version: string) =>
      withSendGate(turn, { manifest: { schema_version: version } as never, sendGate }).sendGate
    expect(at('bench-intake-input/7')).toBe(sendGate)
    expect(at('bench-intake-input/6')).toBeUndefined()
  })
})
