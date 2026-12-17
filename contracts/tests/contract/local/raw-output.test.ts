import { assert } from '@invimport/test-kit/assert'
import { test } from 'vitest'
import {
  assertRawOutputCapture,
  conforms,
  RAW_OUTPUT_LIST_MAX_TURNS,
  RAW_OUTPUT_STDERR_MAX_BYTES,
  RAW_OUTPUT_STDOUT_MAX_BYTES,
  type RawOutputCaptureDto,
} from '../../../src/index.ts'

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

test('text limits are counted in stored bytes, not characters', () => {
  // Each '€' is one UTF-16 unit but three bytes stored.
  const wide = '€'.repeat(Math.floor(RAW_OUTPUT_STDOUT_MAX_BYTES / 3) + 1)
  const stdout = { ...capture().stdout, text: wide }
  assert.throws(() => assertRawOutputCapture(capture({ stdout })), /invalid_raw_output/)
  const exact = { ...capture().stderr, text: 'a'.repeat(RAW_OUTPUT_STDERR_MAX_BYTES) }
  assert.doesNotThrow(() => assertRawOutputCapture(capture({ stderr: exact })))
  const over = { ...capture().stderr, text: 'a'.repeat(RAW_OUTPUT_STDERR_MAX_BYTES + 1) }
  assert.throws(() => assertRawOutputCapture(capture({ stderr: over })), /invalid_raw_output/)
})

const KIB = 1024

/** Text of `count` copies of `unit`, with the stdout or stderr totals of a valid record. */
function filled(stream: 'stdout' | 'stderr', unit: string, count: number) {
  return capture({ [stream]: { ...capture()[stream], text: unit.repeat(count) } })
}

for (const [stream, limit] of [
  ['stdout', 1536 * KIB],
  ['stderr', 384 * KIB],
] as const) {
  test(`${stream} text is limited to ${limit / KIB} KiB as stored, JSON-escaped`, () => {
    // Each unit's stored size: 'a' 1 byte, '€' 3, a quote 2, U+0001 6.
    for (const [unit, size] of [
      ['a', 1],
      ['€', 3],
      ['"', 2],
      ['\u0001', 6],
    ] as const) {
      const fits = Math.floor(limit / size)
      assert.doesNotThrow(
        () => assertRawOutputCapture(filled(stream, unit, fits)),
        undefined,
        undefined,
        `${unit} fits`,
      )
      assert.throws(
        () => assertRawOutputCapture(filled(stream, unit, fits + 1)),
        /invalid_raw_output/,
        `${unit} over`,
      )
    }
  })
}

test('a 512 KiB stdout tail of plain text is accepted', () => {
  assert.doesNotThrow(() => assertRawOutputCapture(filled('stdout', 'a', 576 * KIB)))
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

const meta = {
  stdout: { ...totals, lines_read: 1, lines_omitted: 0 },
  stderr: totals,
  redactions: 0,
  incomplete: false,
}
const available = {
  turn: '2',
  available: true,
  provider: 'claude',
  settled_state: 'failed',
  captured_at: '2026-12-11T01:02:03.456Z',
  meta,
}

test('a turn list carries metadata and availability, never text', () => {
  const list = {
    turn_count: '2',
    turns: [available, { turn: '1', available: false }],
    failure_turn: '2',
  }
  assert.ok(conforms('RawOutputTurnList', list))
  const withText = { ...list, turns: [{ ...available, stdout: 'printed' }] }
  assert.strictEqual(conforms('RawOutputTurnList', withText), false)
  const unavailableWithMeta = { ...list, turns: [{ turn: '1', available: false, meta }] }
  assert.strictEqual(conforms('RawOutputTurnList', unavailableWithMeta), false)
})

test('a turn list holds at most the newest 50 turns, numbered from 1', () => {
  const turns = Array.from({ length: RAW_OUTPUT_LIST_MAX_TURNS + 1 }, (_, index) => ({
    turn: String(index + 1),
    available: false,
  }))
  assert.strictEqual(conforms('RawOutputTurnList', { turn_count: '51', turns }), false)
  assert.ok(conforms('RawOutputTurnList', { turn_count: '51', turns: turns.slice(1) }))
  const zero = { turn_count: '1', turns: [{ turn: '0', available: false }] }
  assert.strictEqual(conforms('RawOutputTurnList', zero), false)
  assert.ok(conforms('RawOutputTurnList', { turn_count: '0', turns: [] }))
})

test("a turn read is either unavailable or the turn's text with its metadata", () => {
  assert.ok(conforms('RawOutputTurn', { turn: '1', available: false }))
  assert.ok(conforms('RawOutputTurn', { ...available, stdout: 'printed', stderr: '' }))
  assert.strictEqual(conforms('RawOutputTurn', available), false)
  const capture = { stdout: 'printed', stderr: '' }
  assert.strictEqual(conforms('RawOutputTurn', { ...available, ...capture, extra: 1 }), false)
})
