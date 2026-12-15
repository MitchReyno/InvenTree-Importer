import { Type, type Static, type TProperties } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'

import { SessionState } from './processing.ts'
import { CursorSequence, IsoTime, Revision } from './scalars.ts'

/**
 * Stdout's limit in stored bytes. The recorder keeps a 64 KiB head and a 512 KiB tail; the limit
 * is older builds' worst case, 256 KiB of UTF-8 escaped six bytes a character, so their records
 * stay valid.
 */
export const RAW_OUTPUT_STDOUT_MAX_BYTES = 1536 * 1024
/** Stderr's limit in stored bytes: the recorder keeps 64 KiB; older builds' 64 KiB escaped. */
export const RAW_OUTPUT_STDERR_MAX_BYTES = 384 * 1024

const object = <T extends TProperties>(properties: T) =>
  Type.Object(properties, { additionalProperties: false })

const count = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })

const streamTotals = {
  bytes_read: count,
  bytes_kept: count,
  bytes_omitted: count,
  bytes_refused: count,
}

/**
 * One provider turn's raw output, redacted where the CLI ran. `text` limits are stored bytes,
 * checked by `assertRawOutputCapture`; the schema's own `maxLength` counts UTF-16 units only.
 */
export const RawOutputCapture = object({
  stdout: object({
    text: Type.String({ maxLength: RAW_OUTPUT_STDOUT_MAX_BYTES }),
    ...streamTotals,
    lines_read: count,
    lines_omitted: count,
  }),
  stderr: object({
    text: Type.String({ maxLength: RAW_OUTPUT_STDERR_MAX_BYTES }),
    ...streamTotals,
  }),
  redactions: count,
  incomplete: Type.Boolean(),
  withheld: Type.Optional(Type.Literal('credentials_unestablished')),
})
export type RawOutputCaptureDto = Static<typeof RawOutputCapture>

/** The bytes `JSON.stringify` writes for one UTF-16 unit that isn't half of a surrogate pair. */
function unitBytes(code: number) {
  if (code === 0x22 || code === 0x5c || code === 0x08 || code === 0x0c) {
    return 2
  }
  if (code === 0x0a || code === 0x0d || code === 0x09) {
    return 2
  }
  if (code < 0x20) {
    return 6
  }
  if (code < 0x80) {
    return 1
  }
  if (code < 0x800) {
    return 2
  }
  // A lone surrogate is written as `\uXXXX`.
  return code >= 0xd800 && code <= 0xdfff ? 6 : 3
}

const isHigh = (code: number) => code >= 0xd800 && code <= 0xdbff

const isLow = (code: number) => code >= 0xdc00 && code <= 0xdfff

/** The UTF-8 bytes `JSON.stringify` gives a string, quotes included, counted without building it. */
export function jsonStringBytes(text: string) {
  return storedTextBytes(text) + 2
}

/** The bytes `text` adds to a stored record: its JSON-escaped UTF-8 length without the quotes. */
export function storedTextBytes(text: string) {
  let bytes = 0
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    if (isHigh(code) && isLow(text.charCodeAt(index + 1))) {
      bytes += 4
      index += 1
    } else {
      bytes += unitBytes(code)
    }
  }
  return bytes
}

/** Where the longest start of `text` that stores in `budget` bytes ends, never inside a pair. */
export function storedPrefixEnd(text: string, budget: number) {
  let bytes = 0
  let index = 0
  while (index < text.length) {
    const code = text.charCodeAt(index)
    const pair = isHigh(code) && isLow(text.charCodeAt(index + 1))
    const size = pair ? 4 : unitBytes(code)
    if (bytes + size > budget) {
      break
    }
    bytes += size
    index += pair ? 2 : 1
  }
  return index
}

/** Where the longest end of `text` that stores in `budget` bytes starts, never inside a pair. */
export function storedSuffixStart(text: string, budget: number) {
  let bytes = 0
  let index = text.length
  while (index > 0) {
    const code = text.charCodeAt(index - 1)
    const pair = isLow(code) && index >= 2 && isHigh(text.charCodeAt(index - 2))
    const size = pair ? 4 : unitBytes(code)
    if (bytes + size > budget) {
      break
    }
    bytes += size
    index -= pair ? 2 : 1
  }
  return index
}

/** The record's shape and its stored-byte text limits, as every receiver checks it. */
export function assertRawOutputCapture(value: unknown): asserts value is RawOutputCaptureDto {
  if (!Value.Check(RawOutputCapture, value)) {
    throw new Error('invalid_raw_output')
  }
  const stdoutBytes = storedTextBytes(value.stdout.text)
  const stderrBytes = storedTextBytes(value.stderr.text)
  if (stdoutBytes > RAW_OUTPUT_STDOUT_MAX_BYTES || stderrBytes > RAW_OUTPUT_STDERR_MAX_BYTES) {
    throw new Error('invalid_raw_output')
  }
  const withheldWithText = value.withheld !== undefined && (stdoutBytes > 0 || stderrBytes > 0)
  if (withheldWithText) {
    throw new Error('invalid_raw_output')
  }
}

/** Turns a list read returns at most, newest first. */
export const RAW_OUTPUT_LIST_MAX_TURNS = 50

/** A record's totals and flags: everything but its text. */
export const RawOutputMeta = object({
  stdout: object({ ...streamTotals, lines_read: count, lines_omitted: count }),
  stderr: object(streamTotals),
  redactions: count,
  incomplete: Type.Boolean(),
  withheld: Type.Optional(Type.Literal('credentials_unestablished')),
})
export type RawOutputMetaDto = Static<typeof RawOutputMeta>

/** A known turn with no record kept in the last 14 days: never captured, or expired. */
const unavailableTurn = object({ turn: Revision, available: Type.Literal(false) })

const availableFields = {
  turn: Revision,
  available: Type.Literal(true),
  provider: Type.Union([Type.Literal('claude'), Type.Literal('codex')]),
  /** The state the turn's settlement committed. */
  settled_state: SessionState,
  captured_at: IsoTime,
  meta: RawOutputMeta,
}

export const RawOutputTurnSummary = Type.Union([unavailableTurn, object(availableFields)])
export type RawOutputTurnSummaryDto = Static<typeof RawOutputTurnSummary>

/** An attempt's newest turns, without text. */
export const RawOutputTurnList = object({
  /** The attempt's turns so far; more than the list holds when older ones are not shown. */
  turn_count: CursorSequence,
  turns: Type.Array(RawOutputTurnSummary, { maxItems: RAW_OUTPUT_LIST_MAX_TURNS }),
  /** The turn the attempt's current failure belongs to, when its latest turn failed. */
  failure_turn: Type.Optional(Revision),
})
export type RawOutputTurnListDto = Static<typeof RawOutputTurnList>

/** One turn's redacted text, with its totals and flags. */
export const RawOutputTurn = Type.Union([
  unavailableTurn,
  object({
    ...availableFields,
    stdout: Type.String({ maxLength: RAW_OUTPUT_STDOUT_MAX_BYTES }),
    stderr: Type.String({ maxLength: RAW_OUTPUT_STDERR_MAX_BYTES }),
  }),
])
export type RawOutputTurnDto = Static<typeof RawOutputTurn>

export const rawOutputSchemas = {
  RawOutputMeta,
  RawOutputTurnSummary,
  RawOutputTurnList,
  RawOutputTurn,
}
