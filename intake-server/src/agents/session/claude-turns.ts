import { NativeSessionError, providerError } from '#/agents/failures/failure-model.ts'
import type { AgentSelectionDto } from '@invimport/contracts'
import { isDeepStrictEqual } from 'node:util'
import { record } from '#/agents/child/child.ts'
import { requireClaudeKeySource } from './claude-auth.ts'
import { requireClaudeSessionConfig } from './session-admission.ts'

/**
 * What a Claude init frame may change from one turn of the process to the next: the CLI reports
 * its current directory, which the agent's shell can change, and gives each frame its own ID.
 */
const TURN_FIELDS = new Set(['cwd', 'uuid'])

/** Whether a later turn's init frame repeats the admitted one in everything else. */
export function repeatsClaudeInit(
  admitted: Record<string, unknown>,
  later: Record<string, unknown>,
) {
  const rest = (init: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(init).filter(([key]) => !TURN_FIELDS.has(key)))

  return isDeepStrictEqual(rest(admitted), rest(later))
}

/**
 * The frame checks of one Claude process and the turns it runs, each begun by an init frame.
 * After its result the CLI starts another turn for input queued during the last one, such as an
 * operator item written during its last model call or a background task that finished: Claude
 * Code 2.1.319 does both offline, even after its input closes. A later turn must repeat the
 * admitted init and reach a result of its own.
 */
export class ClaudeTurns {
  private admitted: Record<string, unknown> | undefined
  private running = false
  private assistantError: unknown

  constructor(
    private readonly selection: AgentSelectionDto,
    private readonly sessionId: string,
    /** The session's tool names as the init frame lists them, sorted. */
    private readonly expectedTools: readonly string[],
    private readonly mcpServer: string,
    /** Whether a failed sign-in is the session's own key or token, so the person must log in. */
    private readonly keyedLogin: boolean,
  ) {}

  /** An init has begun a turn whose result hasn't been read. */
  get open() {
    return this.running
  }

  /** Checks an init frame and begins its turn; returns the model it reports. */
  begin(message: Record<string, unknown>) {
    requireClaudeSessionConfig(message)
    const tools = Array.isArray(message.tools) ? [...message.tools].sort() : []
    const servers = Array.isArray(message.mcp_servers) ? message.mcp_servers.map(record) : []
    const onlyAppTools =
      JSON.stringify(tools) === JSON.stringify(this.expectedTools) &&
      servers.length === 1 &&
      servers[0].name === this.mcpServer &&
      servers[0].status === 'connected'
    if (
      this.running ||
      message.session_id !== this.sessionId ||
      typeof message.model !== 'string'
    ) {
      throw new NativeSessionError('agent_protocol_invalid')
    }
    if (!onlyAppTools) {
      throw new NativeSessionError('agent_tool_refused')
    }
    requireClaudeKeySource(this.selection, message)
    if (this.admitted && !repeatsClaudeInit(this.admitted, message)) {
      throw new NativeSessionError('agent_protocol_invalid')
    }
    this.admitted ??= message
    this.running = true
    return message.model
  }

  /** Checks any frame; returns whether it is a turn's successful result, which ends that turn. */
  read(message: Record<string, unknown>) {
    if (
      message.type === 'assistant' &&
      message.error === 'authentication_failed' &&
      this.keyedLogin
    ) {
      throw new NativeSessionError('agent_login_required', {
        providerError: providerError('claude', { kind: message.error }),
      })
    }
    if (message.type === 'assistant' && message.error !== undefined) {
      // Kept to name why the turn fails; only a listed kind is ever retained.
      this.assistantError = message.error
    }
    if (message.type === 'assistant') {
      const content = record(message.message).content
      if (!Array.isArray(content)) {
        throw new NativeSessionError('agent_protocol_invalid')
      }
      for (const block of content.map(record)) {
        const appTool =
          block.type === 'tool_use' &&
          typeof block.name === 'string' &&
          this.expectedTools.includes(block.name)
        if (!appTool && !['text', 'thinking', 'redacted_thinking'].includes(String(block.type))) {
          throw new NativeSessionError('agent_tool_refused')
        }
      }
    }
    if (message.type !== 'result') {
      return false
    }
    if (!this.admitted || message.session_id !== this.sessionId) {
      throw new NativeSessionError('agent_protocol_invalid')
    }
    if (message.is_error !== false || message.subtype !== 'success') {
      const login =
        this.selection.authentication === 'api_key' &&
        (message.api_error_status === 401 || message.api_error_status === 403)
      throw new NativeSessionError(login ? 'agent_login_required' : 'agent_turn_failed', {
        providerError: providerError('claude', {
          kind: this.assistantError,
          result: message.subtype,
          httpStatus: message.api_error_status,
        }),
      })
    }
    this.running = false
    // A later turn's failure is named by its own frames.
    this.assistantError = undefined
    return true
  }
}
