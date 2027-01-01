import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { RAW_OUTPUT_EVENT_CAPACITY, RawOutputEvents } from './events.ts'

useSystemClock()

/** Events whose writes wait until the test finishes them. */
function held() {
  const lines: Record<string, unknown>[] = []
  const pending: ((written: boolean) => void)[] = []
  const events = new RawOutputEvents((line, done) => {
    lines.push(JSON.parse(line))
    pending.push(done)
  })
  events.enable()
  const finish = (written = true) => pending.shift()!(written)
  const settle = () => {
    while (pending.length > 0) {
      finish()
    }
  }
  const names = () => lines.map(({ event }) => event)
  return { events, lines, pending, finish, settle, names }
}

describe('events', () => {
  test('events are written one at a time, in order, each at its level', () => {
    const { events, lines, pending, finish } = held()
    events.emit('raw_output_disabled', { reason: 'setting' })
    events.emit('raw_output_storage_full')

    assert.lengthOf(pending, 1)
    finish()
    finish()

    assert.deepInclude(lines[0], { event: 'raw_output_disabled', level: 'info', reason: 'setting' })
    assert.deepInclude(lines[1], { event: 'raw_output_storage_full', level: 'warn' })
    assert.lengthOf(pending, 0)
  })

  test('nothing is written until the events are enabled, or once that is undone', () => {
    const lines: string[] = []
    const events = new RawOutputEvents((line, done) => {
      lines.push(line)
      done(true)
    })

    events.emit('raw_output_disabled')
    const restore = events.enable()
    events.emit('raw_output_queue_full')
    restore()
    events.emit('raw_output_dropped')

    assert.lengthOf(lines, 1)
    assert.include(lines[0], 'raw_output_queue_full')
  })

  test('events past the capacity are counted, and the count goes ahead of the queue', () => {
    const { events, lines, finish, settle, names } = held()
    for (let count = 0; count < RAW_OUTPUT_EVENT_CAPACITY + 3; count += 1) {
      events.emit('raw_output_store_failed')
    }

    finish()

    assert.deepInclude(lines[1], { event: 'raw_output_events_dropped', dropped: 3 })
    settle()
    assert.lengthOf(
      names().filter((name) => name === 'raw_output_store_failed'),
      RAW_OUTPUT_EVENT_CAPACITY,
    )
  })

  test('an accepted event is written between two reports while drops continue', () => {
    const { events, finish, names } = held()
    const overflow = () => {
      for (let count = 0; count <= RAW_OUTPUT_EVENT_CAPACITY; count += 1) {
        events.emit('raw_output_store_failed')
      }
    }
    overflow()
    finish()
    // The first report is in flight, and more events are dropped.
    overflow()
    finish()
    finish()

    assert.deepEqual(names(), [
      'raw_output_store_failed',
      'raw_output_events_dropped',
      'raw_output_store_failed',
      'raw_output_events_dropped',
    ])
  })

  test('a failed write is counted, and reported after a write that succeeds', () => {
    const { events, lines, pending, finish, names } = held()
    events.emit('raw_output_store_failed')
    finish(false)
    // Nothing is retried until another event comes.
    assert.lengthOf(pending, 0)

    events.emit('raw_output_sweep_failed')
    finish()

    assert.deepEqual(names(), [
      'raw_output_store_failed',
      'raw_output_sweep_failed',
      'raw_output_events_dropped',
    ])
    assert.strictEqual(lines[2]!.dropped, 1)
  })

  test('a report that fails gives its count back to the next', () => {
    const { events, lines, finish } = held()
    events.emit('raw_output_store_failed')
    finish(false)
    events.emit('raw_output_store_failed')
    finish()
    finish(false)
    events.emit('raw_output_store_failed')
    finish()

    assert.deepInclude(lines.at(-1), { event: 'raw_output_events_dropped', dropped: 1 })
  })

  test('closing drops what is queued and takes nothing more', () => {
    const { events, finish, names } = held()
    events.emit('raw_output_store_failed')
    events.emit('raw_output_sweep_failed')

    events.close()
    finish()
    events.emit('raw_output_dropped')

    assert.deepEqual(names(), ['raw_output_store_failed'])
  })
})
