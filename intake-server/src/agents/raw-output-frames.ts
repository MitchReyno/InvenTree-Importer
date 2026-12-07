import { strictJson } from '@invimport/contracts/json'
import type { Redactor } from './raw-output-redaction.ts'

export type RawOutputProvider = 'claude' | 'codex'

/** A frame deeper than this, or with more values, is kept only as its size. */
export const WALK_MAX_DEPTH = 64
export const WALK_MAX_NODES = 100_000
/** No single uninterruptible step (parse, redaction, serialization) handles more than this. */
export const STEP_MAX_BYTES = 1024 * 1024
/** A tool-result string this long could never be kept whole, so it is a size marker unscanned. */
export const TOOL_STRING_MAX_BYTES = 256 * 1024
/** Embedded-JSON parse attempts allowed for one tool-output string. */
export const EMBEDDED_JSON_ATTEMPTS = 1000
/** Tool output that prints JSON which itself holds JSON is unwrapped at most this deep. */
const EMBEDDED_MAX_LEVELS = 4

/** Charges work before it starts; a refused charge turns the line into a size marker. */
export interface WorkBudget {
  charge(bytes: number): boolean
}

/** Why a frame keeps no text. */
export class WalkRefused extends Error {}

const utf8 = new TextEncoder()

export function utf8Bytes(text: string) {
  return utf8.encode(text).byteLength
}

/** Claude content blocks the adapter reads or a VM tool session can produce. */
const CLAUDE_BLOCKS = new Set([
  'text',
  'thinking',
  'redacted_thinking',
  'tool_use',
  'tool_result',
  'image',
  'server_tool_use',
  'web_search_tool_result',
])
const CLAUDE_TOOL_RESULT_BLOCKS = new Set(['text', 'image', 'tool_reference'])
const CLAUDE_STREAM_EVENTS = new Set([
  'message_start',
  'content_block_start',
  'content_block_delta',
  'content_block_stop',
  'message_delta',
  'message_stop',
])
const CLAUDE_DELTAS = new Set([
  'text_delta',
  'input_json_delta',
  'thinking_delta',
  'signature_delta',
  'citations_delta',
])

/** Codex app-server notifications a session turn produces, from the protocol bindings. */
const CODEX_METHODS = new Set([
  'error',
  'thread/started',
  'thread/status/changed',
  'thread/tokenUsage/updated',
  'thread/name/updated',
  'thread/settings/updated',
  'thread/compacted',
  'turn/started',
  'turn/completed',
  'turn/diff/updated',
  'turn/plan/updated',
  'item/started',
  'item/completed',
  'item/agentMessage/delta',
  'item/plan/delta',
  'item/commandExecution/outputDelta',
  'item/fileChange/outputDelta',
  'item/mcpToolCall/progress',
  'item/reasoning/summaryTextDelta',
  'item/reasoning/summaryPartAdded',
  'item/reasoning/textDelta',
  'mcpServer/startupStatus/updated',
  'account/updated',
  'account/rateLimits/updated',
  'serverRequest/resolved',
  'skills/changed',
  'model/rerouted',
  'warning',
  'configWarning',
  'deprecationNotice',
])
/** Item types a session can produce, a guest tool session's included. */
const CODEX_ITEMS = new Set([
  'userMessage',
  'agentMessage',
  'reasoning',
  'contextCompaction',
  'plan',
  'mcpToolCall',
  'commandExecution',
  'fileChange',
  'imageView',
  'webSearch',
])
const CODEX_REASONING_DELTAS = new Set([
  'item/reasoning/summaryTextDelta',
  'item/reasoning/textDelta',
])
const CODEX_TOOL_DELTAS = new Set([
  'item/commandExecution/outputDelta',
  'item/fileChange/outputDelta',
])

/** A reasoning block's text fields, replaced wherever the block appears. */
const REASONING_FIELDS: Record<string, readonly string[]> = {
  thinking: ['thinking', 'signature'],
  redacted_thinking: ['data'],
  thinking_delta: ['thinking'],
  signature_delta: ['signature'],
  reasoning: ['summary', 'content', 'text', 'encrypted_content'],
}

/** Reasoning-shaped JSON left in tool output that could not be parsed out of it. */
const REASONING_TYPE =
  /\\*"type\\*"\s*:\s*\\*"(?:thinking|redacted_thinking|reasoning|thinking_delta)\\*"/

type Context = 'plain' | 'tool'

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function everyType(blocks: unknown, known: ReadonlySet<string>) {
  return (
    Array.isArray(blocks) &&
    blocks.every((block) => isRecord(block) && known.has(String(block.type)))
  )
}

function claudeMessageKnown(message: unknown) {
  if (!isRecord(message)) {
    return false
  }
  if (typeof message.content === 'string') {
    return true
  }
  if (!everyType(message.content, CLAUDE_BLOCKS)) {
    return false
  }
  return (message.content as Record<string, unknown>[]).every(
    (block) =>
      block.type !== 'tool_result' ||
      typeof block.content === 'string' ||
      block.content === undefined ||
      everyType(block.content, CLAUDE_TOOL_RESULT_BLOCKS),
  )
}

function claudeStreamEventKnown(event: unknown) {
  if (!isRecord(event) || !CLAUDE_STREAM_EVENTS.has(String(event.type))) {
    return false
  }
  if (event.type === 'content_block_start') {
    return isRecord(event.content_block) && CLAUDE_BLOCKS.has(String(event.content_block.type))
  }
  if (event.type === 'content_block_delta') {
    return isRecord(event.delta) && CLAUDE_DELTAS.has(String(event.delta.type))
  }
  return true
}

/**
 * The `control_response` replies admission reads, reduced to the fields it checks. Any other
 * control reply is unrecognized.
 */
function claudeControlReply(frame: Record<string, unknown>): Record<string, unknown> | undefined {
  const response = frame.response
  if (!isRecord(response) || !isRecord(response.response)) {
    return undefined
  }
  const reply = response.response
  const pending = response.pending_permission_requests
  const wrapper = {
    type: 'control_response',
    response: {
      subtype: response.subtype,
      request_id: response.request_id,
      ...(Array.isArray(pending) ? { pending_permission_requests: pending.length } : {}),
    },
  }
  if (Array.isArray(reply.mcpServers)) {
    const servers = reply.mcpServers.filter(isRecord).map((server) => ({
      name: server.name,
      status: server.status,
      tools: Array.isArray(server.tools)
        ? server.tools.filter(isRecord).map((tool) => ({ name: tool.name }))
        : [],
    }))
    return { ...wrapper, response: { ...wrapper.response, response: { mcpServers: servers } } }
  }
  if ('claude_code_version' in reply) {
    const reviewed = {
      claude_code_version: reply.claude_code_version,
      current_permission_mode: reply.current_permission_mode,
      output_style: reply.output_style,
      session_state: reply.session_state,
      commands: Array.isArray(reply.commands) ? reply.commands.length : undefined,
      agents: Array.isArray(reply.agents)
        ? reply.agents.filter(isRecord).map((agent) => agent.name)
        : undefined,
    }
    return { ...wrapper, response: { ...wrapper.response, response: reviewed } }
  }
  return undefined
}

/** The value to walk for a recognized Claude frame, or undefined for any other layout. */
function claudeFrame(frame: Record<string, unknown>): Record<string, unknown> | undefined {
  switch (frame.type) {
    case 'system':
    case 'result':
      return frame
    case 'assistant':
    case 'user':
      return claudeMessageKnown(frame.message) ? frame : undefined
    case 'stream_event':
      return claudeStreamEventKnown(frame.event) ? frame : undefined
    case 'control_response':
      return claudeControlReply(frame)
    default:
      return undefined
  }
}

function codexItemsKnown(items: unknown) {
  return items === undefined || everyType(items, CODEX_ITEMS)
}

function codexTurnKnown(turn: unknown) {
  return !isRecord(turn) || codexItemsKnown(turn.items)
}

/** The value to walk for a recognized Codex message, or undefined for any other layout. */
function codexFrame(frame: Record<string, unknown>): Record<string, unknown> | undefined {
  const response = 'id' in frame && !('method' in frame) && ('result' in frame || 'error' in frame)
  if (response) {
    return frame
  }
  if (typeof frame.method !== 'string' || !CODEX_METHODS.has(frame.method)) {
    return undefined
  }
  const params = isRecord(frame.params) ? frame.params : {}
  if (frame.method === 'item/started' || frame.method === 'item/completed') {
    return isRecord(params.item) && CODEX_ITEMS.has(String(params.item.type)) ? frame : undefined
  }
  if (frame.method === 'turn/started' || frame.method === 'turn/completed') {
    return codexTurnKnown(params.turn) ? frame : undefined
  }
  if (frame.method === 'thread/started') {
    const turns = isRecord(params.thread) ? params.thread.turns : undefined
    const known = turns === undefined || (Array.isArray(turns) && turns.every(codexTurnKnown))
    return known ? frame : undefined
  }
  return frame
}

/** Whether a property holds tool output, so its strings are scanned for embedded reasoning. */
function toolOutputKey(provider: RawOutputProvider, owner: Record<string, unknown>, key: string) {
  if (provider === 'claude') {
    const toolResult =
      (owner.type === 'tool_result' || owner.type === 'web_search_tool_result') && key === 'content'
    return toolResult || key === 'tool_use_result'
  }
  const command = owner.type === 'commandExecution' && key === 'aggregatedOutput'
  const mcp = owner.type === 'mcpToolCall' && (key === 'result' || key === 'error')
  const patch = owner.type === 'fileChange' && key === 'changes'
  return command || mcp || patch
}

/**
 * One frame's walk: every string and property name redacted, reasoning replaced, tool output
 * scanned for embedded reasoning. Throws `WalkRefused` at a limit; the caller keeps a size marker.
 */
class FrameWalk {
  private nodes = 0
  private embeddedAttempts = 0
  /** Changes made so far, so an embedded scan knows whether its value must be re-serialized. */
  private embeddedChanges = 0

  constructor(
    private readonly provider: RawOutputProvider,
    private readonly redactor: Redactor,
    private readonly budget: WorkBudget,
  ) {}

  frame(value: Record<string, unknown>, method: string | undefined): unknown {
    if (method && (CODEX_REASONING_DELTAS.has(method) || CODEX_TOOL_DELTAS.has(method))) {
      return this.codexDelta(value, method)
    }
    return this.value(value, 0, 'plain', 0)
  }

  private codexDelta(frame: Record<string, unknown>, method: string) {
    const params = isRecord(frame.params) ? frame.params : {}
    const delta = params.delta
    const rest = this.value({ ...frame, params: { ...params, delta: '' } }, 0, 'plain', 0)
    const walkedParams = (rest as Record<string, unknown>).params as Record<string, unknown>
    if (typeof delta === 'string') {
      walkedParams.delta = CODEX_REASONING_DELTAS.has(method)
        ? this.reasoningPlaceholder(delta)
        : this.string(delta, 'tool', 0)
    }
    return rest
  }

  private count(depth: number) {
    this.nodes += 1
    if (this.nodes > WALK_MAX_NODES || depth > WALK_MAX_DEPTH) {
      throw new WalkRefused('walk_limit')
    }
  }

  private value(value: unknown, depth: number, context: Context, level: number): unknown {
    this.count(depth)
    if (typeof value === 'string') {
      return this.string(value, context, level)
    }
    if (Array.isArray(value)) {
      return value.map((item) => this.value(item, depth + 1, context, level))
    }
    if (isRecord(value)) {
      return this.object(value, depth, context, level)
    }
    return value
  }

  private object(value: Record<string, unknown>, depth: number, context: Context, level: number) {
    const reasoning = REASONING_FIELDS[String(value.type)] ?? []
    const result: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) {
      const name = this.redacted(key)
      if (Object.hasOwn(result, name)) {
        throw new WalkRefused('property_collision')
      }
      if (reasoning.includes(key)) {
        this.count(depth + 1)
        result[name] = this.reasoningValue(item)
        continue
      }
      const child =
        context === 'tool' || toolOutputKey(this.provider, value, key) ? 'tool' : 'plain'
      result[name] = this.value(item, depth + 1, child, level)
    }
    return result
  }

  private redacted(text: string) {
    if (!this.budget.charge(utf8Bytes(text))) {
      throw new WalkRefused('budget')
    }
    return this.redactor.redact(text)
  }

  private string(text: string, context: Context, level: number) {
    if (context === 'plain') {
      return this.redacted(text)
    }
    const bytes = utf8Bytes(text)
    if (bytes > TOOL_STRING_MAX_BYTES) {
      return `[tool output: ${bytes} bytes]`
    }
    return this.redacted(this.toolText(text, level))
  }

  /** Tool output with any reasoning block in embedded JSON replaced; see the design's limit. */
  private toolText(text: string, level: number): string {
    if (level >= EMBEDDED_MAX_LEVELS) {
      return REASONING_TYPE.test(text) ? withheldToolText(text) : text
    }
    const whole = this.embedded(text.trim(), level)
    if (whole.parsed) {
      return whole.text ?? text
    }
    // Text no parse covered is checked for reasoning-shaped JSON left in it.
    const uncovered: string[] = []
    const result = text
      .split('\n')
      .map((line) => {
        const start = line.search(/[{[]/)
        if (start === -1) {
          uncovered.push(line)
          return line
        }
        const scanned = this.embedded(line.slice(start).trimEnd(), level)
        if (!scanned.parsed) {
          uncovered.push(line)
          return line
        }
        uncovered.push(line.slice(0, start))
        return scanned.text === undefined ? line : line.slice(0, start) + scanned.text
      })
      .join('\n')
    return REASONING_TYPE.test(uncovered.join('\n')) ? withheldToolText(text) : result
  }

  /**
   * One embedded JSON value: whether it parsed, and its re-serialized text when scanning it
   * changed anything. Not JSON, or past the attempt budget, counts as not parsed.
   */
  private embedded(candidate: string, level: number): { parsed: boolean; text?: string } {
    const looksLikeJson = candidate.startsWith('{') || candidate.startsWith('[')
    if (!looksLikeJson || this.embeddedAttempts >= EMBEDDED_JSON_ATTEMPTS) {
      return { parsed: false }
    }
    this.embeddedAttempts += 1
    const bytes = utf8Bytes(candidate)
    if (bytes > STEP_MAX_BYTES || !this.budget.charge(bytes)) {
      return { parsed: false }
    }
    let parsed: unknown
    try {
      parsed = strictJson(candidate, STEP_MAX_BYTES)
    } catch {
      return { parsed: false }
    }
    const before = this.embeddedChanges
    const scrubbed = new EmbeddedScrub(this, level + 1).value(parsed)
    const changed = this.embeddedChanges !== before
    return changed ? { parsed: true, text: JSON.stringify(scrubbed) } : { parsed: true }
  }

  /** Counts a change an embedded scan made, so its value is re-serialized. */
  noteEmbeddedChange() {
    this.embeddedChanges += 1
  }

  private reasoningPlaceholder(text: string) {
    this.embeddedChanges += 1
    return `[reasoning: ${utf8Bytes(text)} bytes]`
  }

  /** A reasoning field's value: a string, or a list of strings or parts, each replaced by size. */
  reasoningValue(value: unknown): unknown {
    if (typeof value === 'string') {
      return this.reasoningPlaceholder(value)
    }
    if (Array.isArray(value)) {
      return value.map((item) =>
        this.reasoningPlaceholder(typeof item === 'string' ? item : (JSON.stringify(item) ?? '')),
      )
    }
    if (value === undefined || value === null) {
      return value
    }
    return this.reasoningPlaceholder(JSON.stringify(value))
  }

  /** Embedded JSON inside tool output: reasoning replaced, strings scanned again as tool text. */
  embeddedString(text: string, level: number) {
    return this.toolText(text, level)
  }

  embeddedNode(depth: number) {
    this.count(depth)
  }
}

function withheldToolText(text: string) {
  return `[tool output: ${utf8Bytes(text)} bytes, reasoning not separable]`
}

class EmbeddedScrub {
  constructor(
    private readonly walk: FrameWalk,
    private readonly level: number,
  ) {}

  value(value: unknown, depth = 0): unknown {
    this.walk.embeddedNode(depth)
    if (typeof value === 'string') {
      const scanned = this.walk.embeddedString(value, this.level)
      if (scanned !== value) {
        this.walk.noteEmbeddedChange()
      }
      return scanned
    }
    if (Array.isArray(value)) {
      return value.map((item) => this.value(item, depth + 1))
    }
    if (!isRecord(value)) {
      return value
    }
    const reasoning = REASONING_FIELDS[String(value.type)] ?? []
    const result: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) {
      result[key] = reasoning.includes(key)
        ? this.walk.reasoningValue(item)
        : this.value(item, depth + 1)
    }
    return result
  }
}

/** The fixed marker for a line that keeps no text: only its size, nothing from its content. */
export function sizeMarker(bytes: number, reason: 'frame' | 'invalid' | 'unrecognized') {
  const what = {
    frame: 'frame not inspected',
    invalid: 'line not valid JSON',
    unrecognized: 'unrecognized frame',
  }[reason]
  return `[raw-output: ${what}, ${bytes} bytes]`
}

/**
 * One accepted stdout frame as kept text, or a size marker when its layout isn't recognized, a
 * walk limit or the budget is hit, or a credential pattern survives serialization.
 */
export function frameText(
  provider: RawOutputProvider,
  frame: unknown,
  bytes: number,
  redactor: Redactor,
  budget: WorkBudget,
): string {
  if (!isRecord(frame)) {
    return sizeMarker(bytes, 'unrecognized')
  }
  const recognized = provider === 'claude' ? claudeFrame(frame) : codexFrame(frame)
  if (!recognized) {
    return sizeMarker(bytes, 'unrecognized')
  }
  const method = provider === 'codex' && typeof frame.method === 'string' ? frame.method : undefined
  let text: string
  try {
    const walked = new FrameWalk(provider, redactor, budget).frame(recognized, method)
    text = JSON.stringify(walked)
  } catch (error) {
    if (error instanceof WalkRefused) {
      return sizeMarker(bytes, 'frame')
    }
    throw error
  }
  const serializedBytes = utf8Bytes(text)
  if (serializedBytes > STEP_MAX_BYTES || !budget.charge(serializedBytes)) {
    return sizeMarker(bytes, 'frame')
  }
  return redactor.patternRemains(text) ? sizeMarker(bytes, 'frame') : text
}
