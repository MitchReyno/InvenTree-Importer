/**
 * Synthetic provider frames for the raw output recorder. Shapes follow Claude Code's stream-json
 * output and the Codex app-server protocol (`codex app-server generate-ts`, pinned 0.166.0); every value
 * that would be secret or personal is a fixed canary.
 */

export const CANARY = {
  capability: 'cap-7c3e1d04-canary-capability-value',
  apiKey: 'sk-ant-api03-canaryApiKeyValue0123456789',
  oauth: 'sk-ant-oat01-canaryOauthTokenValue0123456789',
  storeToken: 'sk-ant-oat01-canaryStoreTokenValue9876543210',
  opaque: 'opaque-canary-7f3a9b2c4d5e6f708192a3b4',
  jwt: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJjYW5hcnkifQ.c2lnbmF0dXJlY2FuYXJ5',
} as const

export const HOME = '/home/node'

export const claude = {
  init: {
    type: 'system',
    subtype: 'init',
    cwd: `${HOME}/sessions/provider/sessions/job-1`,
    session_id: '0b8e2b6a-5f1c-4d2e-9a7b-1c2d3e4f5a6b',
    tools: ['mcp__intake__status'],
    mcp_servers: [{ name: 'intake', status: 'connected' }],
    model: 'claude-sonnet-4-5',
    permissionMode: 'default',
    apiKeySource: 'none',
    claude_code_version: '2.1.319',
  },
  initializeReply: {
    type: 'control_response',
    response: {
      subtype: 'success',
      request_id: 'req-1',
      response: {
        commands: [],
        agents: [{ name: 'claude', description: 'General agent' }],
        output_style: 'default',
        claude_code_version: '2.1.319',
        current_permission_mode: 'default',
        session_state: 'idle',
        account: { email: 'person@example.test', organization: 'Canary Org' },
      },
    },
  },
  mcpStatusReply: {
    type: 'control_response',
    response: {
      subtype: 'success',
      request_id: 'req-2',
      response: {
        mcpServers: [
          {
            name: 'intake',
            status: 'connected',
            serverInfo: { name: 'intake', version: '1' },
            tools: [{ name: 'status', description: 'Report status' }],
          },
        ],
      },
    },
  },
  thinking: {
    type: 'assistant',
    message: {
      id: 'msg_01',
      type: 'message',
      role: 'assistant',
      model: 'claude-sonnet-4-5',
      content: [
        { type: 'thinking', thinking: 'Private chain of thought.', signature: 'EqQBCkYIBxgCKkB' },
        { type: 'redacted_thinking', data: 'EmwKAhgBEgy3va3pzix' },
        { type: 'text', text: 'Reading the label now.' },
        { type: 'tool_use', id: 'toolu_01', name: 'mcp__intake__status', input: { text: 'ok' } },
      ],
    },
    parent_tool_use_id: null,
    session_id: '0b8e2b6a-5f1c-4d2e-9a7b-1c2d3e4f5a6b',
  },
  thinkingDelta: {
    type: 'stream_event',
    event: {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'thinking_delta', thinking: 'more private reasoning' },
    },
    session_id: '0b8e2b6a-5f1c-4d2e-9a7b-1c2d3e4f5a6b',
  },
  signatureDelta: {
    type: 'stream_event',
    event: {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'signature_delta', signature: 'EqQBCkYIBxgC' },
    },
  },
  toolResult(content: unknown) {
    return {
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'toolu_01', content, is_error: false }],
      },
      parent_tool_use_id: null,
      session_id: '0b8e2b6a-5f1c-4d2e-9a7b-1c2d3e4f5a6b',
    }
  },
  result: {
    type: 'result',
    subtype: 'success',
    is_error: false,
    duration_ms: 1200,
    num_turns: 2,
    result: 'Done.',
    session_id: '0b8e2b6a-5f1c-4d2e-9a7b-1c2d3e4f5a6b',
  },
} as const

/** A line of the agent's own transcript, as a shell tool would print it from disk. */
export const transcriptLine = JSON.stringify({
  type: 'assistant',
  uuid: 'a1',
  message: {
    role: 'assistant',
    content: [{ type: 'thinking', thinking: 'transcript reasoning', signature: 'sig' }],
  },
})

/**
 * Lines of a Codex rollout file, as a reply or tool would quote them, each holding reasoning in a
 * different shape, as the pinned writer persists them. Shapes follow the pinned CLI's `codex-rs/protocol` at `rust-v0.166.0`:
 * a rollout line's `timestamp`, `type` and `payload` (`codex-rs/history`, `RolloutLine` and
 * `RolloutItemWire`), `EventMsg` (`protocol.rs`, tagged by snake_case `type`) as an `event_msg`,
 * `TurnItem::Reasoning` (`items.rs`, tagged by its variant name), and `ResponseItem::Reasoning`
 * with its summary and content parts (`codex app-server generate-ts`).
 */
export const codexRollout = {
  agentReasoning: {
    timestamp: '2026-12-10T09:00:00.000Z',
    type: 'event_msg',
    payload: { type: 'agent_reasoning', text: 'rollout summary reasoning' },
  },
  agentReasoningRawContent: {
    timestamp: '2026-12-10T09:00:00.100Z',
    type: 'event_msg',
    payload: { type: 'agent_reasoning_raw_content', text: 'rollout raw reasoning' },
  },
  turnItem: {
    timestamp: '2026-12-10T09:00:00.400Z',
    type: 'event_msg',
    payload: {
      type: 'item_completed',
      thread_id: 'thr_1',
      turn_id: 'turn_1',
      item: {
        type: 'Reasoning',
        id: 'rs_1',
        summary_text: ['turn item summary reasoning'],
        raw_content: ['turn item raw reasoning'],
      },
    },
  },
  responseItem: {
    timestamp: '2026-12-10T09:00:00.500Z',
    type: 'response_item',
    payload: {
      type: 'reasoning',
      summary: [{ type: 'summary_text', text: 'response summary reasoning' }],
      // `models.rs` writes `content` only when it holds a `reasoning_text` part.
      content: [{ type: 'reasoning_text', text: 'response content reasoning' }],
      encrypted_content: null,
    },
  },
} as const

/**
 * The reasoning deltas the pinned CLI sends while a turn runs, as `EventMsg` values
 * (`protocol.rs`). `rollout/src/policy.rs` keeps them out of rollout files, so they are quoted
 * bare, as from an event stream.
 */
export const codexEventDeltas = {
  reasoningContentDelta: {
    type: 'reasoning_content_delta',
    thread_id: 'thr_1',
    turn_id: 'turn_1',
    item_id: 'rs_1',
    delta: 'event delta reasoning',
    summary_index: 0,
  },
  reasoningRawContentDelta: {
    type: 'reasoning_raw_content_delta',
    thread_id: 'thr_1',
    turn_id: 'turn_1',
    item_id: 'rs_1',
    delta: 'event raw delta reasoning',
    content_index: 0,
  },
} as const

/** Every quotable Codex value that holds reasoning: rollout lines, then bare event deltas. */
export const codexQuotable = [...Object.values(codexRollout), ...Object.values(codexEventDeltas)]

/** The reasoning text `codexQuotable` holds, none of which may reach a record. */
export const codexQuotedReasoning = [
  'rollout summary reasoning',
  'rollout raw reasoning',
  'turn item summary reasoning',
  'turn item raw reasoning',
  'response summary reasoning',
  'response content reasoning',
  'event delta reasoning',
  'event raw delta reasoning',
]

export const codex = {
  initialized: { id: 1, result: { userAgent: 'bench_intake/0.166.0 (Linux; x86_64)' } },
  reasoningStarted: {
    method: 'item/started',
    params: {
      threadId: 'thr_1',
      turnId: 'turn_1',
      item: { type: 'reasoning', id: 'rs_1', summary: [], content: [] },
    },
  },
  summaryDelta: {
    method: 'item/reasoning/summaryTextDelta',
    params: {
      threadId: 'thr_1',
      turnId: 'turn_1',
      itemId: 'rs_1',
      delta: 'Summary reasoning',
      summaryIndex: 0,
    },
  },
  textDelta: {
    method: 'item/reasoning/textDelta',
    params: { threadId: 'thr_1', turnId: 'turn_1', itemId: 'rs_1', delta: 'Raw', contentIndex: 0 },
  },
  partAdded: {
    method: 'item/reasoning/summaryPartAdded',
    params: { threadId: 'thr_1', turnId: 'turn_1', itemId: 'rs_1', summaryIndex: 1 },
  },
  reasoningCompleted: {
    method: 'item/completed',
    params: {
      threadId: 'thr_1',
      turnId: 'turn_1',
      item: {
        type: 'reasoning',
        id: 'rs_1',
        summary: ['Summary reasoning'],
        content: ['Raw reasoning text'],
      },
    },
  },
  agentDelta: {
    method: 'item/agentMessage/delta',
    params: { threadId: 'thr_1', turnId: 'turn_1', itemId: 'msg_1', delta: 'Hello' },
  },
  agentMessage(text: string) {
    return {
      method: 'item/completed',
      params: {
        threadId: 'thr_1',
        turnId: 'turn_1',
        completedAtMs: 1_765_357_200_000,
        item: {
          type: 'agentMessage',
          id: 'msg_1',
          text,
          phase: null,
          memoryCitation: null,
          delivery: null,
          questions: null,
        },
      },
    }
  },
  command(output: string) {
    return {
      method: 'item/completed',
      params: {
        threadId: 'thr_1',
        turnId: 'turn_1',
        item: {
          type: 'commandExecution',
          id: 'cmd_1',
          command: 'cat notes.json',
          cwd: '/home/node/work',
          status: 'completed',
          aggregatedOutput: output,
          exitCode: 0,
        },
      },
    }
  },
  outputDelta(delta: string) {
    return {
      method: 'item/commandExecution/outputDelta',
      params: { threadId: 'thr_1', turnId: 'turn_1', itemId: 'cmd_1', delta },
    }
  },
  turnCompleted: {
    method: 'turn/completed',
    params: {
      threadId: 'thr_1',
      turn: {
        id: 'turn_1',
        status: 'completed',
        items: [{ type: 'reasoning', id: 'rs_2', summary: ['Turn summary'], content: [] }],
      },
    },
  },
  unknownMethod: {
    method: 'rawResponseItem/completed',
    params: { threadId: 'thr_1', item: { secretMethodCanary: true } },
  },
} as const

/** What each CLI writes to stderr when a turn fails; neither writes its reasoning there. */
export const stderr = {
  claude: 'Error: Invalid API key · Please run /login\n',
  codex:
    '2026-12-07T01:00:00.000000Z ERROR codex_core::client: request failed status=401 Unauthorized\n',
}
