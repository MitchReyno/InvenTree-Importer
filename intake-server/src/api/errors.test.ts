import type { FastifyReply, FastifyRequest } from 'fastify'
import { assert, describe, test } from 'vitest'
import { CaptureError } from '#/capture/model.ts'
import { IntakeError } from '#/errors/intake-error.ts'
import { ProcessingError } from '#/processing/model.ts'
import { readModelError } from './errors.ts'

class ReadFailed extends IntakeError {
  readonly code = 'read_failed'
}

const request = { id: 'request-1' } as FastifyRequest

function recordingReply() {
  const sent: { status?: number; body?: unknown } = {}
  const reply = {
    code(status: number) {
      sent.status = status
      return reply
    },
    send(body: unknown) {
      sent.body = body
      return reply
    },
  }
  return { sent, reply: reply as unknown as FastifyReply }
}

function thrownBy(run: () => void): unknown {
  try {
    run()
  } catch (error) {
    return error
  }
  return assert.fail('expected a throw')
}

describe('errors', () => {
  test('a domain error is published with its code and status and the read model message', () => {
    for (const [error, status] of [
      [new CaptureError(404, 'batch_missing'), 404],
      [new ProcessingError('attempt_missing', 409), 409],
    ] as const) {
      const { sent, reply } = recordingReply()
      readModelError('Unavailable.')(error, request, reply)

      assert.deepEqual(sent, {
        status,
        body: {
          code: error.code,
          message: 'Unavailable.',
          recovery: 'none',
          correlation_id: 'request-1',
        },
      })
    }
  })

  test('any other failure is rethrown unanswered, itself when there is no wrapper', () => {
    const { sent, reply } = recordingReply()
    const failure = new Error('disk')

    assert.strictEqual(
      thrownBy(() => readModelError('Unavailable.')(failure, request, reply)),
      failure,
    )
    assert.deepEqual(sent, {})
  })

  test('a wrapper gives the failure our own error with the request it was for', () => {
    const { sent, reply } = recordingReply()
    const failure = new Error('disk')
    const handler = readModelError(
      'Unavailable.',
      (cause, from) => new ReadFailed('read_failed', { cause, context: { id: from.id } }),
    )
    const thrown = thrownBy(() => handler(failure, request, reply))

    assert.instanceOf(thrown, ReadFailed)
    assert.strictEqual(thrown.cause, failure)
    assert.deepEqual(thrown.context, { id: 'request-1' })
    assert.deepEqual(sent, {})
  })

  test('a client error Fastify raised passes the wrapper unchanged', () => {
    const { reply } = recordingReply()
    const rejected = Object.assign(new Error('bad'), { statusCode: 400 })
    const handler = readModelError('Unavailable.', (cause) => new ReadFailed('x', { cause }))

    assert.strictEqual(
      thrownBy(() => handler(rejected, request, reply)),
      rejected,
    )
  })
})
