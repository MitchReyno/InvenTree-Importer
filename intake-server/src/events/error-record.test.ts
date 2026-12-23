import { assert, describe, test } from 'vitest'
import { IntakeError } from '#/errors/intake-error.ts'
import { errorRecord, MAX_ERROR_NODES, UNREADABLE_ERROR, type ErrorRecord } from './error-record.ts'

describe('error-record', () => {
  class TestFailure extends IntakeError {
    readonly code = 'test_failure'
  }

  test('a pg error keeps its message and PostgreSQL fields as the cause of our error', () => {
    // A stand-in shaped as pg-protocol builds one: its `name` is 'error' (messages.js).
    class DatabaseError extends Error {}
    const pg = Object.assign(
      new DatabaseError('duplicate key value violates unique constraint "lots_pkey"'),
      {
        name: 'error',
        code: '23505',
        detail: 'Key (lot_id)=(L-7) already exists.',
        constraint: 'lots_pkey',
        table: 'lots',
      },
    )
    const record = errorRecord(
      new TestFailure('lot write failed', { cause: pg, context: { lot_id: 'L-7' } }),
      'request_failed',
    )
    assert.strictEqual(record.type, 'TestFailure')
    assert.strictEqual(record.code, 'test_failure')
    assert.deepEqual(record.context, { lot_id: 'L-7' })
    const cause = record.cause!
    assert.strictEqual(cause.type, 'DatabaseError')
    assert.strictEqual(cause.name, 'error')
    assert.strictEqual(cause.code, '23505')
    assert.strictEqual(cause.detail, 'Key (lot_id)=(L-7) already exists.')
    assert.strictEqual(cause.constraint, 'lots_pkey')
    assert.strictEqual(cause.table, 'lots')
  })

  test('a system error keeps its syscall, errno, address and port', () => {
    const system = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), {
      code: 'ECONNREFUSED',
      syscall: 'connect',
      errno: -61,
      address: '127.0.0.1',
      port: 5432,
    })
    const cause = errorRecord(system, 'match_scan_failed').cause!
    assert.strictEqual(cause.code, 'ECONNREFUSED')
    assert.strictEqual(cause.syscall, 'connect')
    assert.strictEqual(cause.errno, -61)
    assert.strictEqual(cause.address, '127.0.0.1')
    assert.strictEqual(cause.port, 5432)
  })

  test('a foreign error is presented as unexpected_error naming the event that caught it', () => {
    const record = errorRecord(new TypeError('boom'), 'request_failed')
    assert.strictEqual(record.type, 'UnexpectedError')
    assert.strictEqual(record.code, 'unexpected_error')
    assert.strictEqual(record.caught_by, 'request_failed')
    assert.strictEqual(record.cause!.type, 'TypeError')
    assert.strictEqual(record.cause!.message, 'boom')
  })

  test('a cause chain is recorded five deep and stops at a repeated error', () => {
    let chain: Error = new Error('root')
    for (let depth = 0; depth < 8; depth += 1) {
      chain = new Error(`level ${depth}`, { cause: chain })
    }
    let node: ErrorRecord | undefined = errorRecord(new TestFailure('top', { cause: chain }), 'x')
    let depth = 0
    while (node?.cause) {
      node = node.cause
      depth += 1
    }
    assert.strictEqual(depth, 5)

    const first = new Error('first')
    const second = new Error('second', { cause: first })
    Object.assign(first, { cause: second })
    const cyclic = errorRecord(new TestFailure('wrap', { cause: first }), 'x')
    assert.strictEqual(cyclic.cause!.message, 'first')
    assert.strictEqual(cyclic.cause!.cause!.message, 'second')
    assert.strictEqual(cyclic.cause!.cause!.cause, undefined)
  })

  test('an AggregateError records its first five errors', () => {
    const aggregate = new AggregateError(
      Array.from({ length: 7 }, (_, index) => new Error(`e${index}`)),
      'many',
    )
    const record = errorRecord(new TestFailure('wrap', { cause: aggregate }), 'x').cause!
    assert.deepEqual(
      record.errors!.map((error) => error.message),
      ['e0', 'e1', 'e2', 'e3', 'e4'],
    )
    assert.strictEqual(record.more_errors, 2)
  })

  test('a thrown string and an error whose getters throw are recorded without throwing', () => {
    assert.deepEqual(errorRecord('plain text', 'x').cause, {
      type: 'non_error',
      message: 'plain text',
    })
    const hostile = new Error('hostile')
    Object.defineProperty(hostile, 'message', {
      get() {
        throw new Error('getter')
      },
    })
    Object.defineProperty(hostile, 'detail', {
      get() {
        throw new Error('getter')
      },
    })
    const cause = errorRecord(hostile, 'x').cause!
    assert.strictEqual(cause.type, 'Error')
    assert.strictEqual(cause.message, undefined)
  })

  test('a field PostgreSQL or Node gives with the wrong type is left out', () => {
    const odd = Object.assign(new Error('odd'), { detail: 7, errno: 'EIO', port: 5432, code: 42 })
    const cause = errorRecord(odd, 'x').cause!

    assert.notProperty(cause, 'detail')
    assert.notProperty(cause, 'errno')
    assert.strictEqual(cause.port, 5432)
    assert.strictEqual(cause.code, '42')
  })

  test('the class names the type, and a name is kept only when it says something else', () => {
    const renamed = Object.assign(new TypeError('t'), { name: 'Custom' })
    const anonymous = Object.setPrototypeOf(
      new Error('a'),
      Object.create(Error.prototype, {
        constructor: { value: undefined },
      }),
    ) as Error

    assert.strictEqual(errorRecord(renamed, 'x').cause!.type, 'TypeError')
    assert.strictEqual(errorRecord(renamed, 'x').cause!.name, 'Custom')
    assert.notProperty(errorRecord(new TypeError('t'), 'x').cause!, 'name')
    assert.strictEqual(errorRecord(anonymous, 'x').cause!.type, 'Error')
  })

  test('a value with no string form is recorded as unprintable', () => {
    assert.deepEqual(errorRecord(Object.create(null), 'x').cause, {
      type: 'non_error',
      message: '[unprintable value]',
    })
    assert.strictEqual(errorRecord(undefined, 'x').cause!.message, 'undefined')
  })

  test('a recorded context is a copy, so a later change to the error does not reach it', () => {
    const context = { lot_id: 'L-7' }
    const record = errorRecord(new TestFailure('x', { context }), 'x')
    context.lot_id = 'changed'

    assert.deepEqual(record.context, { lot_id: 'L-7' })
  })

  test('an aggregate entry that throws when read is marked, and the others are kept', () => {
    const errors: unknown[] = [new Error('first'), undefined, new Error('last')]
    const aggregate = new AggregateError([], 'some')
    Object.defineProperty(errors, 1, {
      get() {
        throw new Error('getter')
      },
    })
    Object.defineProperty(aggregate, 'errors', { value: errors })
    const record = errorRecord(aggregate, 'x').cause!

    assert.deepEqual(
      record.errors!.map((error) => error.message ?? error.type),
      ['first', UNREADABLE_ERROR, 'last'],
    )
    assert.notProperty(record, 'more_errors')
  })

  test('an error an aggregate repeats is counted once and the rest are counted as omitted', () => {
    const shared = new Error('shared')
    const record = errorRecord(new AggregateError([shared, shared, shared], 'x'), 'x').cause!

    assert.lengthOf(record.errors!, 1)
    assert.strictEqual(record.more_errors, 2)
  })

  test('nested aggregates stop at the node cap, counting what was left out', () => {
    const nested = (depth: number): Error =>
      depth === 0
        ? new Error('leaf')
        : new AggregateError(
            Array.from({ length: 4 }, () => nested(depth - 1)),
            `level ${depth}`,
          )
    const record = errorRecord(nested(3), 'x')
    let recorded = 0
    let omitted = 0
    const visit = (node: ErrorRecord) => {
      recorded += 1
      omitted += node.more_errors ?? 0
      node.errors?.forEach(visit)
      if (node.cause) {
        visit(node.cause)
      }
    }
    visit(record)

    assert.strictEqual(recorded, MAX_ERROR_NODES)
    assert.isAbove(omitted, 0)
  })
})
