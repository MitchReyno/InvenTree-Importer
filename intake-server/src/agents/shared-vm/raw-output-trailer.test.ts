import { duplexPair } from 'node:stream'
import type { RawOutputCaptureDto } from '@invimport/contracts'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { assert, describe, test } from 'vitest'
import { rawOutputEvents } from '#/agents/raw-output/events.ts'
import { rawOutputCutoff } from '#/agents/raw-output/raw-output.ts'
import { manualClock, useClock } from '#test/support/clocks.ts'
import { Frames } from './frames.ts'
import {
  awaitTrailer,
  RAW_OUTPUT_FIELD,
  RAW_OUTPUT_TRAILER_WAIT_MS,
  readTrailer,
  receivedCutoff,
  remainingMs,
  trailerBytes,
  trailerSource,
  type TrailerRoute,
  type TrailerWait,
} from './raw-output-trailer.ts'

const totals = { bytes_read: 4, bytes_kept: 4, bytes_omitted: 0, bytes_refused: 0 }
const CAPTURE: RawOutputCaptureDto = {
  stdout: { text: 'read', ...totals, lines_read: 1, lines_omitted: 0 },
  stderr: { text: '', ...totals, bytes_read: 0, bytes_kept: 0 },
  redactions: 0,
  incomplete: false,
}
/** A route's totals, with no text. */
const TOTALS: RawOutputCaptureDto = {
  ...CAPTURE,
  stdout: { ...CAPTURE.stdout, text: '', bytes_kept: 0, bytes_omitted: 4 },
}
const KEY: TrailerRoute = { provider: 'codex', authentication: 'api_key' }
const FRAME = { [RAW_OUTPUT_FIELD]: CAPTURE }

/** A manual clock, and the reason of each record dropped. */
function setup(t: TestHooks) {
  const time = manualClock()
  useClock(t, time.clock)
  const dropped: unknown[] = []
  const restoreWriter = rawOutputEvents.useWriter((line, done) => {
    const { event, hop, reason } = JSON.parse(line) as Record<string, unknown>
    assert.deepEqual([event, hop], ['raw_output_dropped', 'final'])
    dropped.push(reason)
    done(true)
  })
  const restoreEnabled = rawOutputEvents.enable()
  testCleanup(t).after(() => {
    restoreEnabled()
    restoreWriter()
  })
  return { dropped, time }
}

/** A receiver waiting for the trailer on one end of a connection, and the sender's end. */
function waiting(t: TestHooks, change: Partial<TrailerWait> = {}) {
  const { dropped, time } = setup(t)
  const [socket, peer] = duplexPair()
  const sender = new Frames(peer)
  const start = () =>
    awaitTrailer({
      frames: new Frames(socket),
      socket,
      route: KEY,
      hop: 'final',
      cutoff: rawOutputCutoff(10_000),
      ...change,
    })
  return { dropped, peer, sender, socket, start, time }
}

describe('raw-output-trailer', () => {
  describe('the trailer a hop sends', () => {
    test('is the record under its field', (t) => {
      const { dropped } = setup(t)

      assert.deepEqual(JSON.parse(String(trailerBytes(CAPTURE, 'final'))), FRAME)
      assert.deepEqual(dropped, [])
    })

    test('is not sent for a damaged record, or one past the frame limit', (t) => {
      const { dropped } = setup(t)
      const size = trailerBytes(CAPTURE, 'final')!.length

      assert.isUndefined(trailerBytes({ ...CAPTURE, redactions: -1 }, 'final'))
      assert.isDefined(trailerBytes(CAPTURE, 'final', size))
      assert.isUndefined(trailerBytes(CAPTURE, 'final', size - 1))
      assert.deepEqual(dropped, ['invalid', 'oversized'])
    })
  })

  describe('the record a trailer carries', () => {
    test('keeps its text on every route but a Codex subscription', (t) => {
      const { dropped } = setup(t)
      const codex: TrailerRoute = { provider: 'codex', authentication: 'subscription' }

      for (const route of [
        KEY,
        { provider: 'claude', authentication: 'api_key' },
        { provider: 'claude', authentication: 'subscription' },
      ] as const) {
        assert.deepEqual(readTrailer(FRAME, route, 'final'), CAPTURE)
      }
      assert.deepEqual(readTrailer({ raw_output: TOTALS }, codex, 'final'), TOTALS)
      assert.deepEqual(dropped, [])

      assert.isUndefined(readTrailer(FRAME, codex, 'final'))
      const written = { raw_output: { ...TOTALS, stderr: { text: 'read', ...totals } } }
      assert.isUndefined(readTrailer(written, codex, 'final'))
      assert.deepEqual(dropped, ['withheld_route', 'withheld_route'])
    })

    test('is refused from a frame that is anything more or less', (t) => {
      const { dropped } = setup(t)

      for (const frame of [
        {},
        { outcome: 'done' },
        { ...FRAME, outcome: 'done' },
        { raw_output: { ...CAPTURE, stdout: undefined } },
      ]) {
        assert.isUndefined(readTrailer(frame, KEY, 'final'))
      }
      assert.deepEqual(dropped, ['invalid', 'invalid', 'invalid', 'invalid'])
    })
  })

  describe('waiting for it', () => {
    test('gives the record, and ends the connection', async (t) => {
      const { dropped, sender, socket, start } = waiting(t)
      const read = start()
      await sender.send(FRAME)

      assert.deepEqual(await read, CAPTURE)
      assert.isTrue(socket.destroyed)
      assert.deepEqual(dropped, [])
    })

    test('gives up after the wait', async (t) => {
      const { dropped, socket, start, time } = waiting(t)
      const read = start()
      assert.strictEqual(time.nextAt(), RAW_OUTPUT_TRAILER_WAIT_MS)
      time.advance(RAW_OUTPUT_TRAILER_WAIT_MS)

      assert.isUndefined(await read)
      assert.isTrue(socket.destroyed)
      assert.deepEqual(dropped, ['late'])
    })

    test('never waits past the cutoff', async (t) => {
      const { dropped, socket, start, time } = waiting(t, { cutoff: rawOutputCutoff(100) })
      const read = start()
      assert.strictEqual(time.nextAt(), 100)
      time.advance(100)
      assert.isUndefined(await read)
      assert.isTrue(socket.destroyed)

      assert.isUndefined(await start(), 'nor starts once it has passed')
      assert.deepEqual(dropped, ['late', 'late'])
    })

    test('a record that came as the thread was held past the wait is late', async (t) => {
      const { dropped, sender, start, time } = waiting(t)
      const read = start()
      await sender.send(FRAME)
      // The timer is due but has not fired, as when other work held the thread.
      time.stepNow(RAW_OUTPUT_TRAILER_WAIT_MS)

      assert.isUndefined(await read)
      assert.deepEqual(dropped, ['late'])
    })

    test('ends with its worker, before or during the wait', async (t) => {
      const stop = new AbortController()
      const { dropped, socket, start } = waiting(t, { signal: stop.signal })
      const read = start()
      stop.abort()
      assert.isUndefined(await read)
      assert.isTrue(socket.destroyed)

      assert.isUndefined(await start())
      assert.deepEqual(dropped, ['late', 'late'])
    })

    test('a frame that cannot be read, or a closed connection, loses only the record', async (t) => {
      const damaged = waiting(t)
      const read = damaged.start()
      await damaged.sender.sendBytes(Buffer.from('not json'))
      assert.isUndefined(await read)
      assert.deepEqual(damaged.dropped, ['unreadable'])

      const closed = waiting(t)
      const unread = closed.start()
      closed.peer.end()
      assert.isUndefined(await unread)
      assert.deepEqual(closed.dropped, ['unreadable'])

      const other = waiting(t)
      const refused = other.start()
      await other.sender.send({ outcome: 'done' })
      assert.isUndefined(await refused)
      assert.deepEqual(other.dropped, ['invalid'])
    })
  })

  describe('a record another process captured', () => {
    const CUTOFF = rawOutputCutoff(1_000)
    /** The sink's source, whether its socket was closed and how often it was read. */
    function source(t: TestHooks, { discarded = false } = {}) {
      const { time } = setup(t)
      const seen = { closed: 0, reads: 0 }
      const discard = new AbortController()
      if (discarded) {
        discard.abort()
      }
      const made = trailerSource(
        'codex',
        async () => {
          seen.reads += 1
          return CAPTURE
        },
        { destroy: () => (seen.closed += 1) },
        discard.signal,
        CUTOFF,
      )
      return { discard, made, seen, time }
    }

    test('is read once, when it is taken, and its reader then owns the socket', async (t) => {
      const { discard, made, seen, time } = source(t)
      assert.strictEqual(seen.reads, 0)

      assert.deepEqual(await made.finalize(discard.signal, CUTOFF), CAPTURE)
      assert.isUndefined(await made.finalize(discard.signal, CUTOFF))
      discard.abort()
      time.advance(1_000)

      assert.deepEqual(seen, { closed: 0, reads: 1 })
      assert.deepEqual(time.pendingTimers(), [])
    })

    test('is left unread, its socket closed, once discarded or past the cutoff', async (t) => {
      const dropped = source(t)
      dropped.discard.abort()
      const expired = source(t)
      expired.time.advance(1_000)
      const never = source(t, { discarded: true })

      for (const { discard, made, seen } of [dropped, expired, never]) {
        assert.isUndefined(await made.finalize(discard.signal, CUTOFF))
        assert.deepEqual(seen, { closed: 1, reads: 0 })
      }
    })
  })

  test('the time left crosses a hop as whole milliseconds', (t) => {
    const { time } = setup(t)
    time.advance(400)
    assert.strictEqual(remainingMs(rawOutputCutoff(1_000.9)), 600)
    assert.strictEqual(remainingMs(rawOutputCutoff(100)), 0)

    assert.strictEqual(receivedCutoff({ cutoff_ms: 600 }, 50), rawOutputCutoff(650))
    assert.strictEqual(receivedCutoff({ cutoff_ms: 0 }, 50), rawOutputCutoff(50))
    for (const field of [
      undefined,
      null,
      600,
      [600],
      {},
      { cutoff_ms: '600' },
      { cutoff_ms: 0.5 },
      { cutoff_ms: -1 },
    ]) {
      assert.isUndefined(receivedCutoff(field, 50), JSON.stringify(field))
    }
  })
})
