import { Value } from '@sinclair/typebox/value'
import { Type, type Static, type TProperties } from '@sinclair/typebox'

/** Stdout keeps a 32 KiB head and a 224 KiB tail of whole lines, markers included. */
export const RAW_OUTPUT_STDOUT_MAX_BYTES = 256 * 1024
/** Stderr keeps its last 64 KiB, markers included. */
export const RAW_OUTPUT_STDERR_MAX_BYTES = 64 * 1024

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
 * One provider turn's raw output, redacted where the CLI ran. `text` limits are UTF-8 bytes,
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

const utf8 = new TextEncoder()

/** The record's shape and its UTF-8 text limits, as every receiver checks it. */
export function assertRawOutputCapture(value: unknown): asserts value is RawOutputCaptureDto {
  if (!Value.Check(RawOutputCapture, value)) {
    throw new Error('invalid_raw_output')
  }
  const stdoutBytes = utf8.encode(value.stdout.text).byteLength
  const stderrBytes = utf8.encode(value.stderr.text).byteLength
  if (stdoutBytes > RAW_OUTPUT_STDOUT_MAX_BYTES || stderrBytes > RAW_OUTPUT_STDERR_MAX_BYTES) {
    throw new Error('invalid_raw_output')
  }
  const withheldWithText = value.withheld !== undefined && (stdoutBytes > 0 || stderrBytes > 0)
  if (withheldWithText) {
    throw new Error('invalid_raw_output')
  }
}
