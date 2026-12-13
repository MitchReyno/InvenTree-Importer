import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { closeSync, openSync, read, write, writeFileSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import { RAW_OUTPUT_EVENT_CAPACITY, RawOutputEvents } from '#/agents/raw-output-events.ts'
import { describe } from 'node:test'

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

  const events = (lines: string[]) =>
    lines.map((line) => JSON.parse(line) as Record<string, unknown>)

  test('events are written one at a time, in order', async () => {
    const held = heldWriter()
    const sink = new RawOutputEvents(held.writer)
    sink.emit({ event: 'first' })
    sink.emit({ event: 'second' })
    assert.equal(held.inFlight, 1)
    assert.deepEqual(events(held.lines), [{ event: 'first' }])
    await held.drain()
    assert.deepEqual(events(held.lines), [{ event: 'first' }, { event: 'second' }])
  })

  test('past its capacity the sink drops events and reports how many once it has room', async () => {
    const held = heldWriter()
    const sink = new RawOutputEvents(held.writer)
    const emitted = RAW_OUTPUT_EVENT_CAPACITY + 40
    for (let index = 0; index < emitted; index += 1) {
      sink.emit({ event: 'e', index })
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
    const sink = new RawOutputEvents(held.writer)
    sink.emit({ event: 'in flight' })
    sink.emit({ event: 'queued' })
    sink.close()
    sink.emit({ event: 'after close' })
    await held.drain()
    assert.deepEqual(events(held.lines), [{ event: 'in flight' }])
  })

  test('a write blocked on a stalled stderr leaves the event loop and file I/O running', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'raw-output-events-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const fifo = join(root, 'stderr')
    execFileSync('mkfifo', [fifo])
    // Read and write ends, so the write end opens; nothing reads until the test drains it.
    const reader = openSync(fifo, 'r+')
    const writerFd = openSync(fifo, 'w')
    const sink = new RawOutputEvents((line, done) => write(writerFd, line, () => done(true)))
    const big = 'x'.repeat(64 * 1024)
    for (let index = 0; index < 8; index += 1) {
      sink.emit({ event: 'big', text: big })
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
    sink.close()
    // Drain the pipe so the blocked write can finish before the descriptors close.
    const buffer = Buffer.alloc(256 * 1024)
    let drained = 0
    for (let round = 0; round < 40; round += 1) {
      drained += await new Promise<number>((resolve) =>
        read(reader, buffer, 0, buffer.length, null, (_error, bytes) => resolve(bytes ?? 0)),
      )
      if (drained >= big.length) {
        await sleep(20)
        break
      }
    }
    closeSync(writerFd)
    closeSync(reader)
  })

  test('a write that fails, as a full nonblocking pipe does, is counted as dropped', async () => {
    const lines: string[] = []
    const sink = new RawOutputEvents((line, done) => {
      lines.push(line)
      done(!line.includes('"lost'))
    })
    sink.emit({ event: 'lost one' })
    sink.emit({ event: 'lost two' })
    sink.emit({ event: 'kept' })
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
    const sink = new RawOutputEvents((_line, done) => {
      attempts += 1
      done(false)
    })
    sink.emit({ event: 'refused' })
    await sleep(50)
    assert.equal(attempts, 1)
    sink.emit({ event: 'next' })
    await sleep(50)
    // The new event is tried once; the report of both waits for a write that succeeds.
    assert.equal(attempts, 2)
  })

  test('once a write succeeds again, the dropped count follows it', async () => {
    const lines: string[] = []
    let failing = true
    const sink = new RawOutputEvents((line, done) => {
      lines.push(line)
      done(!failing)
    })
    sink.emit({ event: 'refused' })
    failing = false
    sink.emit({ event: 'kept' })
    await sleep(10)
    assert.deepEqual(events(lines).slice(-2), [
      { event: 'kept' },
      { event: 'raw_output_events_dropped', dropped: 1 },
    ])
  })

  test('after an overflow, a busy but healthy stderr still gets the dropped count promptly', async () => {
    const held = heldWriter()
    const sink = new RawOutputEvents(held.writer)
    const emitted = RAW_OUTPUT_EVENT_CAPACITY + 10
    for (let index = 0; index < emitted; index += 1) {
      sink.emit({ event: 'e', index })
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
    const sink = new RawOutputEvents(held.writer)
    for (let index = 0; index < RAW_OUTPUT_EVENT_CAPACITY + 10; index += 1) {
      sink.emit({ event: 'e', index })
    }
    // One new event arrives (and is dropped) during every write, while stderr keeps up.
    for (let round = 0; round < 40; round += 1) {
      sink.emit({ event: 'arriving', round })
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
