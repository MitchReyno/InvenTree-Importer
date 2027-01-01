import type { FastifyReply, FastifyRequest } from 'fastify'
import { assert, describe, test } from 'vitest'
import { CaptureError } from '#/capture/model.ts'
import { IntakeError } from '#/errors/intake-error.ts'
import { Refusal } from '#/errors/refusal.ts'
import { ProcessingError } from '#/processing/model.ts'
import { answerRefusals } from './errors.ts'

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

const message = () => 'Unavailable.'

describe('errors', () => {
  test('a refusal of any class is published with its status, code and details', () => {
    for (const [error, status, details] of [
      [new CaptureError(404, 'batch_missing'), 404, {}],
      [new CaptureError(409, 'stock_field_changed', ['quantity']), 409, { fields: ['quantity'] }],
      [new ProcessingError('attempt_missing', 409), 409, {}],
      [new Refusal(503, 'target_unavailable'), 503, {}],
    ] as const) {
      const { sent, reply } = recordingReply()
      answerRefusals({ message })(error, request, reply)

      assert.strictEqual(sent.status, status)
      assert.deepEqual(JSON.parse(JSON.stringify(sent.body)), {
        code: error.code,
        message: 'Unavailable.',
        recovery: 'none',
        correlation_id: 'request-1',
        ...details,
      })
    }
  })

  test('the module words the message and the recovery from the code', () => {
    const { sent, reply } = recordingReply()
    const handler = answerRefusals({
      message: (code) => `About ${code}.`,
      recovery: (code) => (code === 'revision_conflict' ? 'refresh' : 'review'),
    })

    handler(new Refusal(409, 'revision_conflict'), request, reply)
    assert.include(sent.body, { message: 'About revision_conflict.', recovery: 'refresh' })
    handler(new Refusal(409, 'batch_archived'), request, reply)
    assert.include(sent.body, { message: 'About batch_archived.', recovery: 'review' })
  })

  test('any other failure is rethrown unanswered, itself when there is no wrapper', () => {
    const { sent, reply } = recordingReply()
    const own = new ReadFailed('read_failed')

    for (const failure of [new Error('disk'), own]) {
      assert.strictEqual(
        thrownBy(() => answerRefusals({ message })(failure, request, reply)),
        failure,
      )
    }
    assert.deepEqual(sent, {})
  })

  test('a wrapper gives the failure our own error with the request it was for', () => {
    const { sent, reply } = recordingReply()
    const failure = new Error('disk')
    const handler = answerRefusals({
      message,
      wrap: (cause, from) => new ReadFailed('read_failed', { cause, context: { id: from.id } }),
    })
    const thrown = thrownBy(() => handler(failure, request, reply))

    assert.instanceOf(thrown, ReadFailed)
    assert.strictEqual(thrown.cause, failure)
    assert.deepEqual(thrown.context, { id: 'request-1' })
    assert.deepEqual(sent, {})
  })

  test('a client error Fastify raised passes the wrapper unchanged', () => {
    const { reply } = recordingReply()
    const rejected = Object.assign(new Error('bad'), { statusCode: 400 })
    const handler = answerRefusals({ message, wrap: (cause) => new ReadFailed('x', { cause }) })

    assert.strictEqual(
      thrownBy(() => handler(rejected, request, reply)),
      rejected,
    )
  })
})
