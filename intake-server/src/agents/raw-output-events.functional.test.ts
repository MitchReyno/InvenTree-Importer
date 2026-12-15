import { useSystemClock } from '#test/support/clocks.ts'
import { test, describe } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { closeSync, openSync, read, write, writeFileSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  RAW_OUTPUT_EVENT_CAPACITY,
  RawOutputEvents,
  type EventWriter,
} from '#/agents/raw-output-events.ts'
import { MAX_STRING_CHARS, recordingLog } from '#/events/log.ts'
import { captureLogs } from '#test/support/logs.ts'

useSystemClock()

describe('raw-output-events', () => {
  /** A writer that holds each write until the test lets it finish. */
  function heldWriter() {
    const lines: string[] = []
    const pending: (() => void)[] = []
    return {
      lines,
      writer: (line: string, done: (written: boolean) => void) => {
        lines.push(line)
        pending.push(() => done(true))
      },
      /** Finishes the write in flight, if any. */
      async drainOne() {
        pending.shift()?.()
        await Promise.resolve()
      },
      /** Finishes the writes in flight, one at a time, until none is left. */
      async drain() {
        while (pending.length) {
          pending.shift()!()
          await Promise.resolve()
        }
      },
      get inFlight() {
        return pending.length
      },
    }
  }

  /** A sink switched on, whose records are formatted as the process's logger formats them. */
  const sinkOf = (writer: EventWriter) => {
    const sink = new RawOutputEvents(writer)
    sink.enable()
    return sink
  }

  /** Emits a record standing for one event, labelled by its hop; `detail` is not compared. */
  const emit = (sink: RawOutputEvents, label: string, detail: string | number = '') =>
    sink.emit('raw_output_dropped', { hop: label, reason: String(detail) })

  /** Each written record: its label, or the dropped count for a report. */
  const events = (lines: string[]) =>
    lines.map((line) => {
      const record = JSON.parse(line) as Record<string, unknown>
      return record.event === 'raw_output_events_dropped'
        ? { event: record.event, dropped: record.dropped }
        : { event: record.hop }
    })

  test('each event is written as a record of the process’s logger', async (t) => {
    captureLogs(t, { role: 'vm-guest' })
    const held = heldWriter()
    const sink = sinkOf(held.writer)
    sink.emit('raw_output_queue_full', { dropped: 3 })
    const [record] = held.lines.map((line) => JSON.parse(line) as Record<string, unknown>)
    assert.equal(typeof record.time, 'string')
    assert.partialDeepStrictEqual(record, {
      level: 'warn',
      role: 'vm-guest',
      event: 'raw_output_queue_full',
      dropped: 3,
    })
    assert.ok(held.lines[0].endsWith('\n'))
  })

  test('an event emitted before the events are enabled is dropped, not counted', async () => {
    const held = heldWriter()
    const sink = new RawOutputEvents(held.writer)
    emit(sink, 'early')
    sink.enable()
    emit(sink, 'kept')
    await held.drain()
    assert.deepEqual(events(held.lines), [{ event: 'kept' }])
  })

  test('attaching a logger switches nothing on', async () => {
    const held = heldWriter()
    const sink = new RawOutputEvents(held.writer)
    // A recorder would format the event, so an attach that still used its logger would queue it.
    sink.attach(recordingLog())
    emit(sink, 'early')
    await held.drain()
    assert.deepEqual(events(held.lines), [])
  })

  test('an event below the process’s minimum level is never queued', async (t) => {
    captureLogs(t, { level: 'warn' })
    const held = heldWriter()
    const sink = sinkOf(held.writer)
    sink.emit('raw_output_disabled', { sqlstate: null })
    emit(sink, 'kept')
    assert.deepEqual(events(held.lines), [{ event: 'kept' }])
  })

  test('an event’s line goes to the sink’s writer, not to the process’s stream', async (t) => {
    const captured = captureLogs(t)
    const held = heldWriter()
    const sink = sinkOf(held.writer)
    emit(sink, 'queued')
    assert.deepEqual(events(held.lines), [{ event: 'queued' }])
    assert.deepEqual(captured.records, [])
  })

  test('events are written one at a time, in order', async () => {
    const held = heldWriter()
    const sink = sinkOf(held.writer)
    emit(sink, 'first')
    emit(sink, 'second')
    assert.equal(held.inFlight, 1)
    assert.deepEqual(events(held.lines), [{ event: 'first' }])
    await held.drain()
    assert.deepEqual(events(held.lines), [{ event: 'first' }, { event: 'second' }])
  })

  test('past its capacity the sink drops events and reports how many once it has room', async () => {
    const held = heldWriter()
    const sink = sinkOf(held.writer)
    const emitted = RAW_OUTPUT_EVENT_CAPACITY + 40
    for (let index = 0; index < emitted; index += 1) {
      emit(sink, 'e', index)
    }
    // The capacity held, the one in flight included, and the rest counted.
    const dropped = emitted - RAW_OUTPUT_EVENT_CAPACITY
    await held.drain()
    const written = events(held.lines)
    assert.equal(written.length, RAW_OUTPUT_EVENT_CAPACITY + 1)
    assert.deepEqual(
      written.filter((event) => event.event === 'raw_output_events_dropped'),
      [{ event: 'raw_output_events_dropped', dropped }],
    )
  })

  test('closing drops what is still queued and writes nothing more', async () => {
    const held = heldWriter()
    const sink = sinkOf(held.writer)
    emit(sink, 'in flight')
    emit(sink, 'queued')
    sink.close()
    emit(sink, 'after close')
    await held.drain()
    assert.deepEqual(events(held.lines), [{ event: 'in flight' }])
  })

  test('a write blocked on a stalled stderr leaves the event loop and file I/O running', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'raw-output-events-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    const fifo = join(root, 'stderr')
    execFileSync('mkfifo', [fifo])
    // Read and write ends, so the write end opens; nothing reads until the test drains it.
    const reader = openSync(fifo, 'r+')
    const writerFd = openSync(fifo, 'w')
    let inFlight = 0
    const sink = sinkOf((line, done) => {
      inFlight += 1
      write(writerFd, line, () => {
        inFlight -= 1
        done(true)
      })
    })
    // Each record holds a field at the logger's string limit; together they overfill the pipe.
    const big = 'x'.repeat(MAX_STRING_CHARS)
    for (let index = 0; index < 40; index += 1) {
      emit(sink, 'big', big)
    }
    await sleep(100)
    // The pipe is full and a write is blocked in the thread pool; other work goes on.
    const file = join(root, 'turn.txt')
    writeFileSync(file, 'turn data')
    const started = performance.now()
    assert.equal(await readFile(file, 'utf8'), 'turn data')
    let ticks = 0
    await new Promise<void>((resolve) => {
      const tick = () => {
        ticks += 1
        if (ticks < 5) {
          setImmediate(tick)
        } else {
          resolve()
        }
      }
      setImmediate(tick)
    })
    assert.ok(performance.now() - started < 1000)
    assert.equal(inFlight, 1, 'a write is blocked')
    sink.close()
    // Drain the pipe so the blocked write can finish before the descriptors close.
    const buffer = Buffer.alloc(256 * 1024)
    while (inFlight > 0) {
      await new Promise<number>((resolve) =>
        read(reader, buffer, 0, buffer.length, null, (_error, bytes) => resolve(bytes ?? 0)),
      )
      await sleep(20)
    }
    closeSync(writerFd)
    closeSync(reader)
  })

  test('a write that fails, as a full nonblocking pipe does, is counted as dropped', async () => {
    const lines: string[] = []
    const sink = sinkOf((line, done) => {
      lines.push(line)
      done(!line.includes('"lost'))
    })
    emit(sink, 'lost one')
    emit(sink, 'lost two')
    emit(sink, 'kept')
    await Promise.resolve()
    const written = events(lines)
    const reported = written
      .filter((event) => event.event === 'raw_output_events_dropped')
      .reduce((sum, event) => sum + Number(event.dropped), 0)
    assert.equal(reported, 2)
    assert.deepEqual(
      written.filter((event) => event.event === 'kept'),
      [{ event: 'kept' }],
    )
  })

  test('a refused write is not retried on its own; its count waits for the next event', async () => {
    let attempts = 0
    const sink = sinkOf((_line, done) => {
      attempts += 1
      done(false)
    })
    emit(sink, 'refused')
    await sleep(50)
    assert.equal(attempts, 1)
    emit(sink, 'next')
    await sleep(50)
    // The new event is tried once; the report of both waits for a write that succeeds.
    assert.equal(attempts, 2)
  })

  test('once a write succeeds again, the dropped count follows it', async () => {
    const lines: string[] = []
    let failing = true
    const sink = sinkOf((line, done) => {
      lines.push(line)
      done(!failing)
    })
    emit(sink, 'refused')
    failing = false
    emit(sink, 'kept')
    await sleep(10)
    assert.deepEqual(events(lines).slice(-2), [
      { event: 'kept' },
      { event: 'raw_output_events_dropped', dropped: 1 },
    ])
  })

  test('after an overflow, a busy but healthy stderr still gets the dropped count promptly', async () => {
    const held = heldWriter()
    const sink = sinkOf(held.writer)
    const emitted = RAW_OUTPUT_EVENT_CAPACITY + 10
    for (let index = 0; index < emitted; index += 1) {
      emit(sink, 'e', index)
    }
    // The first write succeeds while the queue is still full: the count goes next.
    await held.drainOne()
    assert.deepEqual(events(held.lines)[1], {
      event: 'raw_output_events_dropped',
      dropped: emitted - RAW_OUTPUT_EVENT_CAPACITY,
    })
  })

  test('drop reports never come twice in a row, so accepted events keep moving', async () => {
    const held = heldWriter()
    const sink = sinkOf(held.writer)
    for (let index = 0; index < RAW_OUTPUT_EVENT_CAPACITY + 10; index += 1) {
      emit(sink, 'e', index)
    }
    // One new event arrives (and is dropped) during every write, while stderr keeps up.
    for (let round = 0; round < 40; round += 1) {
      emit(sink, 'arriving', round)
      await held.drainOne()
    }
    const kinds = events(held.lines).map((event) => event.event)
    for (let index = 1; index < kinds.length; index += 1) {
      const pair =
        kinds[index - 1] === 'raw_output_events_dropped' &&
        kinds[index] === 'raw_output_events_dropped'
      assert.equal(pair, false, `two reports in a row at ${index}`)
    }
    assert.ok(kinds.filter((kind) => kind === 'e').length >= 15)
  })
})
