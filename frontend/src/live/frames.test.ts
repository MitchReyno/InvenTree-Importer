import { describe, expect, test } from 'vitest'
import { boundCursor, headsRegressed, parseLiveFrame, refuseRepeatedStreams } from './frames'

const streamA = '10000000-0000-4000-8000-000000000001'
const streamB = '10000000-0000-4000-8000-000000000002'
const batchA = '20000000-0000-4000-8000-000000000001'
const batchB = '20000000-0000-4000-8000-000000000002'
const session = '30000000-0000-4000-8000-000000000001'

// The first two are one number as JavaScript doubles; the last is longer, but sorts first as text.
const LOWER = '9007199254740992'
const HIGHER = '9007199254740993'
const LONGER = '10000000000000000'

const cursorA = (sequence: string) => ({ stream_id: streamA, sequence, batch_id: batchA })

const cursorB = (sequence: string) => ({ stream_id: streamB, sequence, batch_id: batchB })

describe('parseLiveFrame', () => {
  const heartbeat = '{"type":"heartbeat","protocol":"bench-intake-live/3"}'

  test('reads a contract frame, keeping its sequence exact', () => {
    const message = `{"type":"ready","protocol":"bench-intake-live/3","truncated":false,"cursors":[{"stream_id":"${streamA}","sequence":"9007199254740993","batch_id":"${batchA}"}]}`
    expect(parseLiveFrame(message)).toEqual({
      type: 'ready',
      protocol: 'bench-intake-live/3',
      truncated: false,
      cursors: [{ stream_id: streamA, sequence: '9007199254740993', batch_id: batchA }],
    })
    expect(parseLiveFrame(heartbeat)).toEqual({
      type: 'heartbeat',
      protocol: 'bench-intake-live/3',
    })
  })

  test.each([
    ['a binary message', new TextEncoder().encode(heartbeat).buffer, /^invalid_frame$/],
    ['an already parsed value', JSON.parse(heartbeat) as unknown, /^invalid_frame$/],
    ['text that is not JSON', heartbeat.slice(0, -1), /^invalid_json$/],
    [
      'a repeated key',
      '{"type":"ready","type":"heartbeat","protocol":"bench-intake-live/3"}',
      /^duplicate_json_key$/,
    ],
    [
      'another protocol',
      '{"type":"heartbeat","protocol":"bench-intake-live/2"}',
      /^invalid_contract$/,
    ],
    [
      'a field the contract does not name',
      '{"type":"heartbeat","protocol":"bench-intake-live/3","command":"cancel"}',
      /^invalid_contract$/,
    ],
  ])('refuses %s', (_case, data, error) => {
    expect(() => parseLiveFrame(data)).toThrow(error)
  })

  test('reads 65,536 characters, whatever their size in bytes, and refuses one more', () => {
    const progress = `{"type":"progress","protocol":"bench-intake-live/3","batch_id":"${batchA}","stream_id":"${streamA}","sequence":"2","session_id":"${session}","status":{"seq":"1","text":"Lecture de l’étiquette","at":"2026-12-06T01:00:00.000Z"},"min_sort":null,"entries":[]}`
    const longest = progress.padEnd(65_536, ' ')
    expect(new TextEncoder().encode(longest).byteLength).toBeGreaterThan(65_536)
    expect(parseLiveFrame(longest)).toMatchObject({ type: 'progress', sequence: '2' })
    expect(() => parseLiveFrame(`${longest} `)).toThrow(/^invalid_frame$/)
  })
})

describe('refuseRepeatedStreams', () => {
  test('refuses one stream at two sequences, and accepts distinct streams at one sequence', () => {
    expect(() => refuseRepeatedStreams([cursorA(LOWER), cursorA(HIGHER)])).toThrow(
      /^duplicate_cursor$/,
    )
    expect(() => refuseRepeatedStreams([cursorA(HIGHER), cursorB(HIGHER)])).not.toThrow()
    expect(() => refuseRepeatedStreams([])).not.toThrow()
  })
})

describe('boundCursor', () => {
  test.each([
    ['one ahead', LOWER, HIGHER],
    ['ahead with more digits', HIGHER, LONGER],
  ])('returns the stream’s own binding, unchanged, for a frame %s', (_case, bound, sequence) => {
    const bindings = [cursorA(LONGER), cursorB(bound)]
    expect(boundCursor(bindings, cursorB(sequence))).toBe(bindings[1])
    expect(bindings).toEqual([cursorA(LONGER), cursorB(bound)])
  })

  test.each([
    ['before any ready', undefined, cursorA(HIGHER), /^unknown_stream$/],
    ['for a stream the ready did not name', [cursorA(LOWER)], cursorB(HIGHER), /^unknown_stream$/],
    [
      'for another batch than its stream’s',
      [cursorA(LOWER)],
      { ...cursorA(HIGHER), batch_id: batchB },
      /^stream_batch_mismatch$/,
    ],
    ['repeating the sequence', [cursorA(HIGHER)], cursorA(HIGHER), /^cursor_not_ahead$/],
    ['one behind', [cursorA(HIGHER)], cursorA(LOWER), /^cursor_not_ahead$/],
    ['behind with fewer digits', [cursorA(LONGER)], cursorA(HIGHER), /^cursor_not_ahead$/],
  ])('refuses a frame %s', (_case, bindings, frame, error) => {
    expect(() => boundCursor(bindings, frame)).toThrow(error)
  })
})

describe('headsRegressed', () => {
  test.each([
    ['one behind', [cursorA(HIGHER)], [cursorA(LOWER)]],
    ['behind with fewer digits', [cursorA(LONGER)], [cursorA(HIGHER)]],
    [
      'behind on one stream while another moved on, in another order',
      [cursorA(LOWER), cursorB(HIGHER)],
      [cursorB(LOWER), cursorA(HIGHER)],
    ],
  ])('is true for a ready %s', (_case, held, ready) => {
    expect(headsRegressed(held, ready)).toBe(true)
  })

  test.each([
    ['at the held heads', [cursorA(HIGHER)], [cursorA(HIGHER)]],
    ['one ahead', [cursorA(LOWER)], [cursorA(HIGHER)]],
    ['ahead with more digits', [cursorA(HIGHER)], [cursorA(LONGER)]],
    ['naming a new stream at a lower sequence', [cursorA(HIGHER)], [cursorB(LOWER)]],
    ['that dropped a held stream', [cursorA(HIGHER), cursorB(HIGHER)], [cursorA(HIGHER)]],
    ['when the page holds no cursors', [], [cursorA(LOWER)]],
  ])('is false for a ready %s', (_case, held, ready) => {
    expect(headsRegressed(held, ready)).toBe(false)
  })
})
