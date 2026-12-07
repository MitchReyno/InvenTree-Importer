import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  assertRawOutputCapture,
  RAW_OUTPUT_STDERR_MAX_BYTES,
  RAW_OUTPUT_STDOUT_MAX_BYTES,
  type RawOutputCaptureDto,
} from '../src/index.ts'

const totals = { bytes_read: 10, bytes_kept: 10, bytes_omitted: 0, bytes_refused: 0 }

function capture(changes: Partial<RawOutputCaptureDto> = {}): RawOutputCaptureDto {
  return {
    stdout: { text: '{"type":"result"}', ...totals, lines_read: 1, lines_omitted: 0 },
    stderr: { text: '', ...totals },
    redactions: 0,
    incomplete: false,
    ...changes,
  }
}

test('a record within its limits is accepted', () => {
  assert.doesNotThrow(() => assertRawOutputCapture(capture()))
})

test('a record with an extra property is refused', () => {
  assert.throws(() => assertRawOutputCapture({ ...capture(), note: 'x' }), /invalid_raw_output/)
  const stdout = { ...capture().stdout, extra: 1 }
  assert.throws(() => assertRawOutputCapture({ ...capture(), stdout }), /invalid_raw_output/)
})

test('text limits are counted in UTF-8 bytes, not characters', () => {
  // Each '€' is one UTF-16 unit but three UTF-8 bytes.
  const wide = '€'.repeat(Math.floor(RAW_OUTPUT_STDOUT_MAX_BYTES / 3) + 1)
  const stdout = { ...capture().stdout, text: wide }
  assert.throws(() => assertRawOutputCapture(capture({ stdout })), /invalid_raw_output/)
  const exact = { ...capture().stderr, text: 'a'.repeat(RAW_OUTPUT_STDERR_MAX_BYTES) }
  assert.doesNotThrow(() => assertRawOutputCapture(capture({ stderr: exact })))
  const over = { ...capture().stderr, text: 'a'.repeat(RAW_OUTPUT_STDERR_MAX_BYTES + 1) }
  assert.throws(() => assertRawOutputCapture(capture({ stderr: over })), /invalid_raw_output/)
})

test('a withheld record carries totals and no text', () => {
  const withheld = capture({
    stdout: { ...capture().stdout, text: '', bytes_kept: 0 },
    stderr: { ...capture().stderr, text: '', bytes_kept: 0 },
    withheld: 'credentials_unestablished',
  })
  assert.doesNotThrow(() => assertRawOutputCapture(withheld))
  assert.throws(
    () => assertRawOutputCapture({ ...withheld, stdout: capture().stdout }),
    /invalid_raw_output/,
  )
})

test('totals must be non-negative integers', () => {
  const stdout = { ...capture().stdout, bytes_read: -1 }
  assert.throws(() => assertRawOutputCapture(capture({ stdout })), /invalid_raw_output/)
  const fractional = { ...capture().stdout, lines_read: 1.5 }
  assert.throws(() => assertRawOutputCapture(capture({ stdout: fractional })), /invalid_raw_output/)
})
