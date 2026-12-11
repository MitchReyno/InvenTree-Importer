import { strictJson } from '@invimport/contracts/json'
import { decodedFully, type Redactor } from './raw-output-redaction.ts'
import { IntakeError } from '#/errors/intake-error.ts'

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
export class WalkRefused extends IntakeError {
  readonly code = 'walk_refused'
}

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
const CODEX_TEXT_DELTAS = new Set(['item/agentMessage/delta', 'item/plan/delta'])
/** A Claude stream delta's fragment field, kept as its size like a Codex delta. */
const CLAUDE_FRAGMENT_FIELDS = new Map<string, string>([
  ['text_delta', 'text'],
  ['input_json_delta', 'partial_json'],
])

/**
 * Every reasoning shape, by its `type`, with the fields holding its text, replaced wherever the
 * shape appears. The residue check is built from the same types. The Codex shapes are those of
 * the pinned CLI, 0.166.0: app-server items and parts from `codex app-server generate-ts`, and
 * the rollout events and turn items it still reads and writes from `codex-rs/protocol`.
 */
const REASONING_FIELDS = new Map<string, readonly string[]>([
  ['thinking', ['thinking', 'signature']],
  ['redacted_thinking', ['data']],
  ['thinking_delta', ['thinking']],
  ['signature_delta', ['signature']],
  // Codex response item and v2 thread item.
  ['reasoning', ['summary', 'content', 'text', 'encrypted_content']],
  // A Codex reasoning item's summary and content parts.
  ['summary_text', ['text']],
  ['reasoning_text', ['text']],
  // Codex rollout events and their streamed deltas.
  ['agent_reasoning', ['text']],
  ['agent_reasoning_raw_content', ['text']],
  ['reasoning_content_delta', ['delta']],
  ['reasoning_raw_content_delta', ['delta']],
  // A Codex turn item, as `item_started` and `item_completed` carry it.
  ['Reasoning', ['summary_text', 'raw_content']],
])

/**
 * The property names of an object that hold reasoning, read from its `type` and `method` with
 * escapes undone, so an object is classified as its redacted copy will read. A Codex reasoning
 * notification's `params` holds its text in `delta`.
 */
function reasoningKeys(value: Record<string, unknown>) {
  let type = ''
  let method = ''
  for (const [key, item] of Object.entries(value)) {
    const name = decodedName(key)
    if ((name === 'type' || name === 'method') && typeof item === 'string') {
      const decoded = decodedName(item)
      type = name === 'type' ? decoded : type
      method = name === 'method' ? decoded : method
    }
  }
  return {
    fields: REASONING_FIELDS.get(type) ?? [],
    notification: CODEX_REASONING_DELTAS.has(method),
  }
}

/**
 * A property name or discriminator in the one form the record keeps. One escaped too deeply to
 * read can't be classified, so its frame keeps only its size.
 */
function decodedName(text: string) {
  const decoded = decodedFully(text)
  if (decoded === undefined) {
    throw new WalkRefused('escape_depth')
  }
  return decoded
}

/** A Claude stream delta's fragment field, read from its decoded `type`. */
function fragmentField(value: Record<string, unknown>) {
  const type = Object.entries(value).find(([key]) => decodedName(key) === 'type')?.[1]
  return typeof type === 'string' ? CLAUDE_FRAGMENT_FIELDS.get(decodedName(type)) : undefined
}

/** A streamed fragment kept as its size; the completed item carries its text. */
function fragmentMarker(text: string, kind: 'text' | 'tool output') {
  return `[${kind}: ${utf8Bytes(text)} bytes]`
}

/** Whether a property name, decoded, is one of `names`. */
function named(key: string, names: readonly string[]) {
  return names.includes(decodedName(key))
}

/**
 * Reasoning-shaped JSON left in tool output that no parse covered, checked once escapes are
 * undone: any type in `REASONING_FIELDS`, or a Codex reasoning notification.
 */
// TODO(#430): the bare `item/reasoning/` substring also replaces a notification's own method.
const REASONING_RESIDUE = new RegExp(
  `"type"\\s*:\\s*"(?:${[...REASONING_FIELDS.keys()].join('|')})"|item/reasoning/`,
)

/**
 * The readings of text the residue check tests, decoded as the record keeps it: with every
 * backslash dropped, and with JSON whitespace escapes read as whitespace first. A backslash can
 * be an escape or text, so either reading counts. Undefined when escaped too deeply to decode.
 */
// TODO(#665): terminal colour codes between tokens hide reasoning from every reading.
function readings(text: string) {
  const decoded = decodedFully(text)
  if (decoded === undefined) {
    return undefined
  }
  return [decoded.replace(/\\/g, ''), decoded.replace(/\\[tnrbf]/g, ' ').replace(/\\/g, '')]
}

/** How many times a span search may start again after a bracket that never closed. */
const SPAN_RESTARTS = 8

/**
 * Where JSON values may sit in tool text: each top-level balanced bracket span, found in one
 * pass. Quotes count as strings only inside brackets, as prose may hold a stray one. A bracket
 * that never closes starts the search again just after it, a bounded number of times, each pass
 * charged first; past that the spans are unknown and the result is undefined.
 */
function jsonSpans(text: string, charge: (units: number) => boolean) {
  const spans: [number, number][] = []
  let from = 0
  for (let pass = 0; from < text.length; pass += 1) {
    if (pass > SPAN_RESTARTS || !charge(text.length - from)) {
      return undefined
    }
    const unclosed = bracketSpans(text, from, spans)
    if (unclosed === -1) {
      return spans
    }
    from = unclosed + 1
  }
  return spans
}

/** Adds the closed top-level spans from `from` on; returns where an unclosed one starts, or -1. */
function bracketSpans(text: string, from: number, spans: [number, number][]) {
  const closers: string[] = []
  let start = -1
  let inString = false
  let escaped = false
  for (let index = from; index < text.length; index += 1) {
    const char = text[index]!
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (char === '\\') {
        escaped = true
      } else if (char === '"') {
        inString = false
      }
      continue
    }
    if (char === '{' || char === '[') {
      if (!closers.length) {
        start = index
      }
      closers.push(char === '{' ? '}' : ']')
    } else if (char === '}' || char === ']') {
      if (!closers.length) {
        continue
      }
      if (closers.at(-1) !== char) {
        // Not JSON; the search goes on after it.
        closers.length = 0
        continue
      }
      closers.pop()
      if (!closers.length) {
        spans.push([start, index + 1])
      }
    } else if (char === '"' && closers.length) {
      inString = true
    }
  }
  return closers.length ? start : -1
}

function hasReasoningResidue(text: string) {
  const read = readings(text)
  return read === undefined || read.some((reading) => REASONING_RESIDUE.test(reading))
}

/** A registered reasoning field name used as a JSON key, in a shape or a notification's params. */
const REASONING_FIELD_KEY = new RegExp(
  `"(?:${[...new Set([...[...REASONING_FIELDS.values()].flat(), 'delta'])].join('|')})"\\s*:`,
)

/**
 * Whether text holds JSON cut short that may hide reasoning: some reading leaves a bracket open,
 * and some reading uses a reasoning field name as a key. Cut JSON can stop before the `type` that
 * marks it, as when `jq -S` sorts the keys, and its parts that parse alone lose their parent, so
 * neither the order of the keys nor where they sit is trusted. Text escaped too deeply to read
 * counts as such JSON.
 */
// TODO(#664): a preview that closes cut JSON with no type in it keeps the reasoning.
// TODO(#666): a stray bracket and a complete object with such a key withhold the whole string.
function hasCutReasoningJson(text: string) {
  const read = readings(text)
  const decoded = decodedFully(text)
  if (read === undefined || decoded === undefined) {
    return true
  }
  // Only readings that keep escaped quotes escaped can tell a string's brace from structure.
  const open = [text, decoded].some(leavesBracketUnclosed)
  const all = [text, decoded, ...read]
  return open && all.some((reading) => REASONING_FIELD_KEY.test(reading))
}

/** Whether a bracket opened outside a string never closes in order; a wrong closer counts too. */
function leavesBracketUnclosed(text: string) {
  const closers: string[] = []
  let inString = false
  let escaped = false
  for (const char of text) {
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (char === '\\') {
        escaped = true
      } else if (char === '"') {
        inString = false
      }
    } else if (char === '{' || char === '[') {
      closers.push(char === '{' ? '}' : ']')
    } else if ((char === '}' || char === ']') && closers.length && closers.pop() !== char) {
      return true
    } else if (char === '"' && closers.length) {
      inString = true
    }
  }
  return closers.length > 0
}

/**
 * Counts values and depth in one JSON text without building anything, so a line too wide or
 * too deep to walk is a size marker without being parsed.
 */
export function withinWalkLimits(raw: Buffer | string) {
  let values = 1
  let depth = 0
  let inString = false
  let escaped = false
  // Every byte compared is ASCII, so a string's UTF-16 code units serve as well as bytes.
  for (let index = 0; index < raw.length; index += 1) {
    const byte = typeof raw === 'string' ? raw.charCodeAt(index) : raw[index]!
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (byte === 0x5c) {
        escaped = true
      } else if (byte === 0x22) {
        inString = false
      }
      continue
    }
    if (byte === 0x22) {
      inString = true
    } else if (byte === 0x7b || byte === 0x5b) {
      depth += 1
      values += 1
    } else if (byte === 0x7d || byte === 0x5d) {
      depth -= 1
    } else if (byte === 0x2c) {
      values += 1
    }
    if (depth > WALK_MAX_DEPTH || values > WALK_MAX_NODES) {
      return false
    }
  }
  return true
}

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
  /** An estimate of the serialized frame's size, charged before it is serialized. */
  produced = 0
  private embeddedAttempts = 0
  /** Changes made so far, so an embedded scan knows whether its value must be re-serialized. */
  private embeddedChanges = 0

  constructor(
    private readonly provider: RawOutputProvider,
    private readonly redactor: Redactor,
    private readonly budget: WorkBudget,
  ) {}

  frame(value: Record<string, unknown>, method: string | undefined): unknown {
    const fragment = CODEX_TOOL_DELTAS.has(method ?? '') || CODEX_TEXT_DELTAS.has(method ?? '')
    if (method && (CODEX_REASONING_DELTAS.has(method) || fragment)) {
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
      // A delta is a fragment that can split any JSON or value inside it, so it is kept as its
      // size; the completed item carries the whole text, which is scanned.
      walkedParams.delta = CODEX_REASONING_DELTAS.has(method)
        ? this.reasoningPlaceholder(delta)
        : fragmentMarker(delta, CODEX_TOOL_DELTAS.has(method) ? 'tool output' : 'text')
    }
    return rest
  }

  private count(depth: number) {
    this.nodes += 1
    // Punctuation, a number or a literal: a few bytes per value.
    this.produced += 8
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

  private object(
    value: Record<string, unknown>,
    depth: number,
    context: Context,
    level: number,
    held: readonly string[] = [],
  ) {
    // Includes a Codex reasoning notification anywhere, such as in a tool's structured result.
    const { fields, notification } = reasoningKeys(value)
    const reasoning = [...fields, ...held]
    const fragment = level === 0 ? fragmentField(value) : undefined
    const result: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) {
      const name = this.key(key)
      if (Object.hasOwn(result, name)) {
        throw new WalkRefused('property_collision')
      }
      if (named(key, reasoning)) {
        this.count(depth + 1)
        result[name] = this.reasoningValue(item)
        continue
      }
      if (fragment && named(key, [fragment]) && typeof item === 'string') {
        this.count(depth + 1)
        result[name] = fragmentMarker(item, 'text')
        continue
      }
      if (notification && named(key, ['params']) && isRecord(item)) {
        this.count(depth + 1)
        result[name] = this.object(item, depth + 1, context, level, ['delta'])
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
    const result = this.redactor.redact(text)
    this.produced += utf8Bytes(result)
    if (this.produced > STEP_MAX_BYTES) {
      throw new WalkRefused('budget')
    }
    return result
  }

  /**
   * Every string is scanned for embedded reasoning, whichever field carries it, so a block a
   * tool printed and the model then quoted is withheld in both. The context names the marker.
   */
  private string(text: string, context: Context, level: number) {
    const bytes = utf8Bytes(text)
    if (bytes > TOOL_STRING_MAX_BYTES) {
      return context === 'tool' ? `[tool output: ${bytes} bytes]` : `[text: ${bytes} bytes]`
    }
    return this.redacted(this.toolText(text, level))
  }

  /**
   * Tool output with every embedded JSON value scanned, wherever it sits among other text. Each
   * pass over the text is charged before it runs; see the design's limit for reasoning in plain
   * text.
   */
  private toolText(text: string, level: number): string {
    this.charge(utf8Bytes(text))
    // Read whole, so a part that parses alone can't hide the cut parent it came from.
    this.charge(utf8Bytes(text))
    if (hasCutReasoningJson(text)) {
      return withheldToolText(text, 'reasoning')
    }
    if (level >= EMBEDDED_MAX_LEVELS) {
      return hasReasoningResidue(text) ? withheldToolText(text, 'reasoning') : text
    }
    // A refused charge ends the walk here too, as every other charge does.
    const spans = jsonSpans(text, (units) => {
      this.charge(units)
      return true
    })
    if (!spans) {
      return withheldToolText(text, 'uninspected')
    }
    let result = ''
    let uncovered = ''
    let from = 0
    for (const [start, end] of spans) {
      const scanned = this.embedded(text.slice(start, end), level)
      if (scanned.skipped) {
        return withheldToolText(text, 'uninspected')
      }
      if (!scanned.parsed) {
        continue
      }
      // Kept apart, so the text before and after a span can't join into a match.
      uncovered += `${text.slice(from, start)}\n`
      result += text.slice(from, start) + (scanned.text ?? text.slice(start, end))
      from = end
    }
    uncovered += text.slice(from)
    result += text.slice(from)
    this.charge(utf8Bytes(uncovered))
    return hasReasoningResidue(uncovered) ? withheldToolText(text, 'reasoning') : result
  }

  private charge(bytes: number) {
    if (!this.budget.charge(bytes)) {
      throw new WalkRefused('budget')
    }
  }

  /**
   * One embedded JSON value: whether it parsed, and its re-serialized text when scanning it
   * changed anything. `skipped` marks JSON-looking text the attempt, step or work budget left
   * uninspected, which the caller withholds.
   */
  private embedded(
    candidate: string,
    level: number,
  ): { parsed: boolean; skipped?: boolean; text?: string } {
    const looksLikeJson = candidate.startsWith('{') || candidate.startsWith('[')
    if (!looksLikeJson) {
      return { parsed: false }
    }
    if (this.embeddedAttempts >= EMBEDDED_JSON_ATTEMPTS) {
      return { parsed: false, skipped: true }
    }
    this.embeddedAttempts += 1
    const bytes = utf8Bytes(candidate)
    // The preflight scan and the parse are each charged before they run.
    const affordable =
      bytes <= STEP_MAX_BYTES && this.budget.charge(bytes) && this.budget.charge(bytes)
    if (!affordable || !withinWalkLimits(candidate)) {
      return { parsed: false, skipped: true }
    }
    let parsed: unknown
    try {
      parsed = strictJson(candidate, STEP_MAX_BYTES)
    } catch {
      return { parsed: false }
    }
    const before = this.embeddedChanges
    const scrubbed = new EmbeddedScrub(this, level + 1).value(parsed)
    if (this.embeddedChanges === before) {
      return { parsed: true }
    }
    // Re-serializing writes about as much as was parsed; charged before it runs.
    if (!this.budget.charge(bytes)) {
      return { parsed: false, skipped: true }
    }
    return { parsed: true, text: JSON.stringify(scrubbed) }
  }

  /** Counts a change an embedded scan made, so its value is re-serialized. */
  noteEmbeddedChange() {
    this.embeddedChanges += 1
  }

  private reasoningPlaceholder(text: string | number) {
    this.embeddedChanges += 1
    return `[reasoning: ${typeof text === 'string' ? utf8Bytes(text) : text} bytes]`
  }

  /** A reasoning field's value: a string, or a list of strings or parts, each replaced by size. */
  // TODO(#429): a list's placeholders are counted after they are built, not before.
  reasoningValue(value: unknown): unknown {
    if (typeof value === 'string') {
      return this.reasoningPlaceholder(value)
    }
    if (Array.isArray(value)) {
      return value.map((item) =>
        this.reasoningPlaceholder(typeof item === 'string' ? item : this.measured(item)),
      )
    }
    if (value === undefined || value === null) {
      return value
    }
    return this.reasoningPlaceholder(this.measured(value))
  }

  /**
   * The text bytes in a non-string reasoning value, counted without serializing it: each node
   * counts toward the walk limits and each string is charged before it is measured.
   */
  private measured(value: unknown, depth = 0): number {
    this.count(depth)
    if (typeof value === 'string') {
      this.charge(value.length)
      return utf8Bytes(value)
    }
    if (Array.isArray(value)) {
      return value.reduce<number>((sum, item) => sum + this.measured(item, depth + 1), 0)
    }
    if (isRecord(value)) {
      return Object.values(value).reduce<number>(
        (sum, item) => sum + this.measured(item, depth + 1),
        0,
      )
    }
    return String(value).length
  }

  /** A string inside embedded JSON: scanned again as tool text, then redacted. */
  embeddedString(text: string, level: number) {
    return this.redacted(this.toolText(text, level))
  }

  /** A property name inside embedded JSON, redacted like any other. */
  embeddedKey(key: string) {
    return this.key(key)
  }

  /** A property name, redacted. One that holds a reasoning block can't be kept or replaced. */
  private key(key: string) {
    this.charge(utf8Bytes(key))
    if (hasReasoningResidue(key) || hasCutReasoningJson(key)) {
      throw new WalkRefused('reasoning_key')
    }
    // Assigning this name to a plain object sets its prototype instead of keeping the value.
    if (decodedName(key) === '__proto__') {
      throw new WalkRefused('reserved_key')
    }
    return this.redacted(key)
  }

  embeddedNode(depth: number) {
    this.count(depth)
  }
}

function withheldToolText(text: string, why: 'reasoning' | 'uninspected') {
  const reason =
    why === 'reasoning' ? 'reasoning not separable' : 'too much embedded JSON to inspect'
  return `[tool output: ${utf8Bytes(text)} bytes, ${reason}]`
}

class EmbeddedScrub {
  constructor(
    private readonly walk: FrameWalk,
    private readonly level: number,
  ) {}

  value(value: unknown, depth = 0, held: readonly string[] = []): unknown {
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
    const { fields, notification } = reasoningKeys(value)
    const reasoning = [...fields, ...held]
    const result: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) {
      const name = this.walk.embeddedKey(key)
      if (name !== key) {
        this.walk.noteEmbeddedChange()
      }
      if (Object.hasOwn(result, name)) {
        throw new WalkRefused('property_collision')
      }
      if (named(key, reasoning)) {
        result[name] = this.walk.reasoningValue(item)
      } else if (notification && named(key, ['params']) && isRecord(item)) {
        // A Codex reasoning notification printed by a tool: its text is reasoning too.
        this.walk.embeddedNode(depth + 1)
        result[name] = this.value(item, depth + 1, ['delta'])
      } else {
        result[name] = this.value(item, depth + 1)
      }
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
    const walk = new FrameWalk(provider, redactor, budget)
    const walked = walk.frame(recognized, method)
    if (!budget.charge(walk.produced)) {
      return sizeMarker(bytes, 'frame')
    }
    text = JSON.stringify(walked)
  } catch (error) {
    if (error instanceof WalkRefused) {
      return sizeMarker(bytes, 'frame')
    }
    throw error
  }
  if (utf8Bytes(text) > STEP_MAX_BYTES) {
    return sizeMarker(bytes, 'frame')
  }
  if (!budget.charge(utf8Bytes(text))) {
    return sizeMarker(bytes, 'frame')
  }
  return redactor.patternRemains(text) ? sizeMarker(bytes, 'frame') : text
}
