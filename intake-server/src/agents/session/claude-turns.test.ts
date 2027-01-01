import { assert, describe, test } from 'vitest'
import { check, fc } from '@invimport/test-kit/sequence'
import { ClaudeTurns, repeatsClaudeInit } from '#/agents/session/claude-turns.ts'
import { NativeSessionError } from '#/agents/failures/failure-model.ts'

describe('claude-turns', () => {
  const selection = { provider: 'claude', authentication: 'api_key', model: 'test' } as const
  const sessionId = '5013a339-7f19-4c60-97ee-1ff44a4c6370'
  const tools = ['Bash', 'mcp__intake__status']
  // The fields a real 2.1.319 init frame on the agent VM carried (sanitized), with the two that
  // differed in its later init: `cwd` and `uuid`.
  const admitted = {
    type: 'system',
    subtype: 'init',
    cwd: '/sessions/a',
    uuid: '35297c23-3c5a-4b34-ae2f-cb07c589c4d6',
    claude_code_version: '2.1.319',
    permissionMode: 'default',
    output_style: 'default',
    slash_commands: [],
    skills: [],
    additional_directories: [],
    plugins: ['cc-plugin-agents-md', 'cc-plugin-privacy', 'cc-plugin-plugin-authoring'].map(
      (name) => ({ name, path: 'builtin', source: `${name}@builtin` }),
    ),
    session_id: sessionId,
    model: 'claude-sonnet-5-5',
    apiKeySource: 'ANTHROPIC_API_KEY',
    tools: ['mcp__intake__status', 'Bash'],
    mcp_servers: [{ name: 'intake', status: 'connected' }],
  }
  const later = {
    ...admitted,
    cwd: '/sessions/a/tmp.f9j6b0fE8Y',
    uuid: 'b660e52a-749e-4aa8-9bcd-dd31fb9a831a',
  }
  const turns = () => new ClaudeTurns(selection, sessionId, tools, 'intake', true)

  test('a later init may change only its directory and frame ID', () => {
    assert.strictEqual(repeatsClaudeInit(admitted, later), true)
    // Key order is not a difference.
    const reordered = Object.fromEntries(Object.entries(later).reverse())
    assert.strictEqual(repeatsClaudeInit(admitted, reordered), true)
    for (const change of [
      { ...later, session_id: 'other-session' },
      { ...later, model: 'claude-opus-5-5' },
      { ...later, apiKeySource: 'none' },
      { ...later, tools: ['Bash', 'mcp__intake__status'] },
      { ...later, mcp_servers: [{ name: 'intake', status: 'failed' }] },
      { ...later, plugins: [] },
      { ...later, fast_mode_state: 'on' },
    ]) {
      assert.strictEqual(repeatsClaudeInit(admitted, change), false, JSON.stringify(change))
    }
  })

  test('each turn opens at an admitted init and closes at its result', () => {
    const cli = turns()
    assert.strictEqual(cli.open, false)
    assert.strictEqual(cli.begin(admitted), 'claude-sonnet-5-5')
    assert.strictEqual(cli.open, true)
    // A second init before the result is not a turn.
    assert.throws(() => cli.begin(later), /agent_protocol_invalid/)
    cli.read(result())
    assert.strictEqual(cli.open, false)
    assert.strictEqual(cli.begin(later), 'claude-sonnet-5-5')
    assert.strictEqual(cli.open, true)
    cli.read(result())
    // A later turn repeats the first init, not the one before it.
    assert.strictEqual(cli.begin({ ...later, cwd: '/sessions/a/b' }), 'claude-sonnet-5-5')
  })

  test('the first init is admitted only on the session, its tools and its key', () => {
    for (const [change, code] of [
      [{ session_id: 'other-session' }, 'agent_protocol_invalid'],
      [{ model: 42 }, 'agent_protocol_invalid'],
      [{ tools: ['mcp__intake__status'] }, 'agent_tool_refused'],
      [{ mcp_servers: [{ name: 'intake', status: 'failed' }] }, 'agent_tool_refused'],
      [{ mcp_servers: [{ name: 'other', status: 'connected' }] }, 'agent_tool_refused'],
      [{ apiKeySource: 'none' }, 'agent_policy_refused'],
      [{ skills: ['planted'] }, 'agent_policy_refused'],
    ] as const) {
      const cli = turns()
      assert.throws(() => cli.begin({ ...admitted, ...change }), new RegExp(code))
      assert.strictEqual(cli.open, false)
    }
  })

  test('a later init is refused when it differs from the first', () => {
    for (const [change, code] of [
      [{ session_id: 'other-session' }, 'agent_protocol_invalid'],
      [{ tools: ['mcp__intake__status'] }, 'agent_tool_refused'],
      [{ apiKeySource: 'none' }, 'agent_policy_refused'],
      [{ model: 'claude-opus-5-5' }, 'agent_protocol_invalid'],
      [{ fast_mode_state: 'on' }, 'agent_protocol_invalid'],
    ] as const) {
      const cli = turns()
      cli.begin(admitted)
      cli.read(result())
      assert.throws(() => cli.begin({ ...later, ...change }), new RegExp(code))
      assert.strictEqual(cli.open, false)
    }
  })

  const assistant = (content: unknown, error?: string) => ({
    type: 'assistant',
    ...(error ? { error } : {}),
    message: { content },
  })
  const result = (change: Record<string, unknown> = {}) => ({
    type: 'result',
    subtype: 'success',
    is_error: false,
    session_id: sessionId,
    ...change,
  })
  const refusal = (run: () => unknown) => {
    try {
      run()
    } catch (error) {
      return error as NativeSessionError
    }
    return assert.fail('the frame was refused')
  }

  test('frames other than a result pass when they use only app tools and known blocks', () => {
    const cli = turns()
    cli.begin(admitted)
    for (const frame of [
      { type: 'system', subtype: 'task_started' },
      { type: 'user', message: { content: [{ type: 'tool_result' }] } },
      assistant([{ type: 'text' }, { type: 'thinking' }, { type: 'redacted_thinking' }]),
      assistant([{ type: 'tool_use', name: 'mcp__intake__status' }]),
    ]) {
      assert.strictEqual(cli.read(frame), false)
    }
    assert.match(
      refusal(() => cli.read(assistant([{ type: 'tool_use', name: 'advisor' }]))).code,
      /agent_tool_refused/,
    )
    assert.match(
      refusal(() => cli.read(assistant([{ type: 'server_tool_use' }]))).code,
      /agent_tool_refused/,
    )
    assert.match(refusal(() => cli.read(assistant('text'))).code, /agent_protocol_invalid/)
  })

  test('a successful result ends the open turn; one before any init or for another session is refused', () => {
    assert.match(refusal(() => turns().read(result())).code, /agent_protocol_invalid/)
    const cli = turns()
    cli.begin(admitted)
    assert.match(
      refusal(() => cli.read(result({ session_id: 'other' }))).code,
      /agent_protocol_invalid/,
    )
    assert.strictEqual(cli.open, true)
    assert.strictEqual(cli.read(result()), true)
    assert.strictEqual(cli.open, false)
  })

  test('a failed result names the assistant error; a refused key or sign-in asks for login', () => {
    const cli = turns()
    cli.begin(admitted)
    cli.read(assistant([{ type: 'text' }], 'invalid_request'))
    const failed = refusal(() =>
      cli.read(result({ subtype: 'error_during_execution', is_error: true })),
    )
    assert.strictEqual(failed.code, 'agent_turn_failed')
    assert.strictEqual(failed.providerError?.kind, 'invalid_request')
    assert.strictEqual(cli.open, true)
    const refusedKey = refusal(() =>
      turns().read(result({ subtype: 'error_during_execution', api_error_status: 401 })),
    )
    assert.strictEqual(refusedKey.code, 'agent_protocol_invalid')
    const keyed = turns()
    keyed.begin(admitted)
    assert.strictEqual(
      refusal(() => keyed.read(result({ is_error: true, api_error_status: 403 }))).code,
      'agent_login_required',
    )
    const signIn = assistant([{ type: 'text' }], 'authentication_failed')
    assert.strictEqual(refusal(() => turns().read(signIn)).code, 'agent_login_required')
    const subscription = new ClaudeTurns(
      { ...selection, authentication: 'subscription' },
      sessionId,
      tools,
      'intake',
      false,
    )
    assert.strictEqual(subscription.read(signIn), false)
    subscription.begin({ ...admitted, apiKeySource: 'none' })
    assert.strictEqual(
      refusal(() => subscription.read(result({ is_error: true, api_error_status: 401 }))).code,
      'agent_turn_failed',
    )
  })

  test('a later turn fails under its own assistant error, not an earlier one', () => {
    const cli = turns()
    cli.begin(admitted)
    cli.read(assistant([{ type: 'text' }], 'invalid_request'))
    cli.read(result())
    cli.begin(later)
    const failed = refusal(() =>
      cli.read(result({ subtype: 'error_during_execution', is_error: true })),
    )
    assert.strictEqual(failed.code, 'agent_turn_failed')
    assert.strictEqual(failed.providerError?.kind, 'unknown')
  })

  type Event =
    | { kind: 'init'; variant: 'base' | 'drift'; cwd: string }
    | { kind: 'assistant'; tool: string }
    | { kind: 'result'; ok: boolean }
  const EVENT = fc.oneof(
    fc.record({
      kind: fc.constant('init' as const),
      variant: fc.constantFrom('base' as const, 'drift' as const),
      cwd: fc.constantFrom('/sessions/a', '/sessions/a/tmp.1', '/sessions/a/tmp.2'),
    }),
    fc.record({
      kind: fc.constant('assistant' as const),
      tool: fc.constantFrom('mcp__intake__status', 'advisor'),
    }),
    fc.record({ kind: fc.constant('result' as const), ok: fc.boolean() }),
  )

  /** What `ClaudeTurns` should do with one event, from the model's state alone. */
  function expected(
    model: { admitted?: 'base' | 'drift'; open: boolean },
    event: Event,
  ): { outcome: string; open: boolean; admitted?: 'base' | 'drift' } {
    switch (event.kind) {
      case 'init': {
        const repeats = model.admitted === undefined || model.admitted === event.variant
        if (model.open || !repeats) {
          return { ...model, outcome: 'agent_protocol_invalid' }
        }
        return { admitted: model.admitted ?? event.variant, open: true, outcome: 'started' }
      }
      case 'assistant':
        return {
          ...model,
          outcome: event.tool === 'advisor' ? 'agent_tool_refused' : 'read',
        }
      case 'result':
        if (model.admitted === undefined) {
          return { ...model, outcome: 'agent_protocol_invalid' }
        }
        return event.ok
          ? { ...model, open: false, outcome: 'succeeded' }
          : { ...model, outcome: 'agent_turn_failed' }
    }
  }

  function apply(cli: ClaudeTurns, event: Event) {
    try {
      switch (event.kind) {
        case 'init':
          cli.begin({
            ...admitted,
            cwd: event.cwd,
            uuid: event.cwd,
            ...(event.variant === 'drift' ? { fast_mode_state: 'on' } : {}),
          })
          return 'started'
        case 'assistant':
          return cli.read(assistant([{ type: 'tool_use', name: event.tool }]))
            ? 'succeeded'
            : 'read'
        case 'result':
          return cli.read(
            event.ok ? result() : result({ is_error: true, subtype: 'error_during_execution' }),
          )
            ? 'succeeded'
            : 'read'
      }
    } catch (error) {
      return (error as NativeSessionError).code
    }
  }

  test('in any order of inits, frames and results, a turn closes only at its own successful result', async () => {
    await check('intake/claude-turns', 'events', [fc.array(EVENT, { maxLength: 24 })], (events) => {
      const cli = turns()
      let model: { admitted?: 'base' | 'drift'; open: boolean } = { open: false }
      for (const [index, event] of events.entries()) {
        const next = expected(model, event)
        const outcome = apply(cli, event)
        assert.strictEqual(outcome, next.outcome, `step ${index}: ${JSON.stringify(event)}`)
        assert.strictEqual(cli.open, next.open, `step ${index}: ${JSON.stringify(event)}`)
        model = { admitted: next.admitted, open: next.open }
      }
    })
  })
})
