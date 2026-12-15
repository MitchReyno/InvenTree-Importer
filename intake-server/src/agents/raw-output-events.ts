import { write } from 'node:fs'
import { formatRecord, type Level } from '#/events/log.ts'

/** Raw output events held for stderr at most; past it, events are dropped and counted. */
export const RAW_OUTPUT_EVENT_CAPACITY = 64

/** The events raw output writes through this queue, each with its level. */
const EVENT_LEVELS = {
  raw_output_parameter_logging_unset: 'warn',
  raw_output_disabled: 'info',
  raw_output_store_refused: 'warn',
  raw_output_parameter_logging: 'warn',
  raw_output_storage_full: 'warn',
  raw_output_store_failed: 'warn',
  raw_output_logging_unsafe: 'warn',
  raw_output_sweep_failed: 'warn',
  raw_output_connection_unavailable: 'warn',
  raw_output_queue_full: 'warn',
  raw_output_dropped: 'warn',
  raw_output_events_dropped: 'warn',
} as const satisfies Record<string, Level>

export type RawOutputEvent = keyof typeof EVENT_LEVELS

/** Writes one line and calls `done` when it has finished, saying whether all of it was written. */
export type EventWriter = (line: string, done: (written: boolean) => void) => void

/**
 * Writes on fd 2 from libuv's thread pool, so a terminal, file or pipe that stalls never blocks
 * the event loop. `process.stderr.write` can be synchronous for a terminal or a file.
 */
const threadPoolWriter: EventWriter = (line, done) => {
  const bytes = Buffer.byteLength(line)
  // A full nonblocking pipe answers EAGAIN: the line is lost, and counted as dropped.
  // TODO(#836): a partial write leaves a prefix that the next line then follows.
  write(2, line, (error, written) => done(!error && written === bytes))
}

/**
 * Raw output's events, written one at a time off the event loop. The queue holds at most
 * `RAW_OUTPUT_EVENT_CAPACITY` events; later ones are counted and reported once the queue has
 * room. At shutdown, whatever is still queued is dropped; a write already in flight finishes on
 * its own.
 */
export class RawOutputEvents {
  private readonly queue: string[] = []
  private writing = false
  private dropped = 0
  private closed = false
  private lastWritten = true
  private lastWasReport = false
  private enabled = false

  constructor(private writer: EventWriter = threadPoolWriter) {}

  /**
   * Switches the events on. An event emitted before this is dropped, so an entrypoint that wants
   * them calls it at start. Returns a function that puts the previous setting back, for tests.
   */
  enable() {
    const previous = this.enabled
    this.enabled = true
    return () => {
      this.enabled = previous
    }
  }

  emit(event: RawOutputEvent, fields?: Record<string, unknown>) {
    if (this.closed) {
      return
    }
    // TODO(#839): an event below the minimum level is counted as dropped when the queue is full.
    // The write in flight counts toward the capacity, so at most this many are ever held.
    const held = this.queue.length + (this.writing ? 1 : 0)
    if (held >= RAW_OUTPUT_EVENT_CAPACITY) {
      this.dropped += 1
      return
    }
    const line = this.record(event, fields)
    if (line === undefined) {
      return
    }
    this.queue.push(line)
    this.pump()
  }

  /**
   * The event's record line, formatted as the process's logger formats it; none below the
   * minimum level, and none until the events are enabled.
   */
  private record(event: RawOutputEvent, fields?: Record<string, unknown>) {
    if (!this.enabled) {
      return undefined
    }
    return formatRecord(EVENT_LEVELS[event], { event, ...fields })
  }

  /** Drops what is queued; nothing more is written. */
  close() {
    this.closed = true
    this.queue.length = 0
  }

  /** Swaps the writer, for tests; returns a function that puts the previous one back. */
  useWriter(writer: EventWriter) {
    const previous = this.writer
    this.writer = writer
    return () => {
      this.writer = previous
    }
  }

  private pump() {
    if (this.writing || this.closed) {
      return
    }
    // After a write that succeeded, a pending count goes ahead of the queue, so a busy queue
    // can't hold it back; after one that failed, it waits for a success.
    // Never two reports in a row, so events already accepted keep moving while drops continue.
    const report = this.lastWritten && !this.lastWasReport ? this.droppedReport() : undefined
    const queued = report === undefined ? this.queue.shift() : undefined
    const next = report ?? (queued === undefined ? undefined : { line: queued, counts: 1 })
    if (next === undefined) {
      return
    }
    this.writing = true
    this.lastWasReport = report !== undefined
    this.writer(next.line, (written) => {
      this.writing = false
      this.lastWritten = written
      if (!written) {
        this.dropped += next.counts
        // A refused write isn't retried on its own: the count waits for the next event.
        if (!this.queue.length) {
          return
        }
      }
      this.pump()
    })
  }

  private droppedReport() {
    if (this.dropped === 0) {
      return undefined
    }
    const dropped = this.dropped
    this.dropped = 0
    // A report that fails gives its count back, to be reported with the next.
    const line = this.record('raw_output_events_dropped', { dropped })
    return line === undefined ? undefined : { line, counts: dropped }
  }
}

/** This process's raw output events. */
export const rawOutputEvents = new RawOutputEvents()
