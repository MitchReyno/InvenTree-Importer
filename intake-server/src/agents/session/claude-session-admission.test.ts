import { assert, describe, expect, test } from 'vitest'
import type { AgentChild } from '#/agents/child/child.ts'
import { manualClock, useClock } from '#test/support/clocks.ts'
import { admitClaudeSession, ClaudeEndedBeforeAdmission } from './claude-session-admission.ts'

type Frame = Record<string, unknown>
type Context = Parameters<typeof useClock>[0]

const TOOLS = ['status', 'ask', 'propose']
const AGENTS = ['claude', 'Explore', 'general-purpose', 'Plan', 'statusline-setup']

const agents = (names: string[]) => names.map((name) => ({ name }))
/** What Claude's CLI answers `initialize` with when nothing has customised it. */
const CONFIGURATION: Frame = {
  claude_code_version: '2.1.319',
  current_permission_mode: 'default',
  output_style: 'default',
  session_state: 'idle',
  commands: [],
  agents: agents(AGENTS),
}
const server = (change: Frame = {}): Frame => ({
  name: 'intake',
  status: 'connected',
  tools: TOOLS.map((name) => ({ name })),
  ...change,
})

/**
 * A CLI that answers each control request: `initialize` with `configuration`, then each
 * `mcp_status` with the next of `servers`, the last of them from then on.
 */
function world(
  t: Context,
  {
    configuration = {},
    servers = [[server()]],
    frame = (answer: Frame): Frame | undefined => answer,
  }: {
    configuration?: Frame
    servers?: Frame[][]
    /** Changes what the CLI writes back; undefined ends it. */
    frame?: (answer: Frame, asked: string) => Frame | undefined
  } = {},
) {
  const time = manualClock()
  useClock(t, time.clock)
  const asked: string[] = []
  let reply: Frame | undefined
  const child = {
    send: async (sent: { request_id: string; request: { subtype: string } }) => {
      const { subtype } = sent.request
      asked.push(subtype)
      const status = asked.filter((name) => name === 'mcp_status').length
      const response =
        subtype === 'initialize'
          ? { ...CONFIGURATION, ...configuration }
          : { mcpServers: servers[Math.min(status, servers.length) - 1] }
      const { request_id } = sent
      reply = frame(
        { type: 'control_response', response: { request_id, subtype: 'success', response } },
        subtype,
      )
    },
    next: async () => reply,
  } as unknown as AgentChild
  const stop = new AbortController()
  return { admit: () => admitClaudeSession(child, TOOLS, stop.signal), asked, stop, time }
}

const settle = () => new Promise((resolve) => setImmediate(resolve))

describe('claude-session-admission', () => {
  test('an unmodified CLI with exactly the session’s tools is admitted', async (t) => {
    const { admit, asked, time } = world(t)

    await admit()

    assert.deepEqual(asked, ['initialize', 'mcp_status'])
    assert.isUndefined(time.nextAt(), 'its deadline is cancelled')
  })

  test('a subscription’s own web-fetch agent is admitted too', async (t) => {
    await world(t, { configuration: { agents: agents(['web-fetch', ...AGENTS]) } }).admit()
  })

  test('any other configuration is refused before its tools are asked about', async (t) => {
    for (const configuration of [
      { claude_code_version: '2.1.320' },
      { current_permission_mode: 'bypassPermissions' },
      { output_style: 'concise' },
      { session_state: 'running' },
      { commands: [{ name: 'deploy' }] },
      { commands: undefined },
      { agents: agents([...AGENTS, 'mine']) },
      { agents: agents(AGENTS.slice(1)) },
      { agents: undefined },
    ]) {
      const { admit, asked } = world(t, { configuration })

      await expect(admit(), JSON.stringify(configuration)).rejects.toThrow('agent_policy_refused')
      assert.deepEqual(asked, ['initialize'])
    }
  })

  test('any other server or tool is refused', async (t) => {
    for (const servers of [
      [],
      [server(), server({ name: 'other' })],
      [server({ name: 'other' })],
      [server({ status: 'failed' })],
      [server({ tools: undefined })],
      [server({ tools: [...TOOLS, 'shell'].map((name) => ({ name })) })],
      [server({ tools: TOOLS.slice(1).map((name) => ({ name })) })],
    ]) {
      await expect(
        world(t, { servers: [servers] }).admit(),
        JSON.stringify(servers),
      ).rejects.toThrow('agent_tool_refused')
    }
  })

  test('a server still connecting is asked about again until it has connected', async (t) => {
    const pending = [server({ status: 'pending', tools: undefined })]
    const { admit, asked, time } = world(t, { servers: [pending, pending, [server()]] })

    const admitted = admit()
    for (let polls = 1; polls <= 2; polls += 1) {
      await settle()
      assert.lengthOf(asked, 1 + polls)
      time.advance(100)
    }
    await admitted

    assert.lengthOf(asked, 4)
  })

  test('a server that never connects is given up after 45 seconds', async (t) => {
    const pending = [server({ status: 'pending', tools: undefined })]
    const { admit, stop, time } = world(t, { servers: [pending] })

    let ended = false
    const admitting = admit().finally(() => {
      ended = true
    })
    const admitted = expect(admitting).rejects.toThrow('agent_admission_timeout')
    await settle()
    time.advance(44_999)
    await settle()
    assert.isFalse(ended)
    time.advance(1)
    await admitted
    stop.abort()
  })

  test('a CLI that ends instead of answering is told apart from one that refuses', async (t) => {
    for (const frame of [() => undefined, () => ({ type: 'result' })]) {
      await expect(world(t, { frame }).admit()).rejects.toBeInstanceOf(ClaudeEndedBeforeAdmission)
    }
  })

  test('an answer to another request, or a failed one, is refused', async (t) => {
    for (const change of [{ request_id: 'other' }, { subtype: 'error' }]) {
      const frame = (answer: Frame) => ({
        ...answer,
        response: { ...(answer.response as Frame), ...change },
      })
      await expect(world(t, { frame }).admit()).rejects.toThrow('agent_policy_refused')
    }
    await expect(
      world(t, { frame: (answer) => ({ ...answer, type: 'assistant' }) }).admit(),
    ).rejects.toThrow('agent_policy_refused')
  })

  test('a CLI already asking permission for a tool is refused', async (t) => {
    const asking = (requests: unknown[]) => (answer: Frame) => ({
      ...answer,
      response: { ...(answer.response as Frame), pending_permission_requests: requests },
    })

    await world(t, { frame: asking([]) }).admit()
    await expect(world(t, { frame: asking([{}]) }).admit()).rejects.toThrow('agent_tool_refused')
  })
})
