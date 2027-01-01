import type { FastifyRequest } from 'fastify'
import { assert, describe, test } from 'vitest'
import { CaptureError } from '#/capture/model.ts'
import { commandKey, pathId } from './request.ts'

const ID = '0d9f6c5e-7b1a-4c8d-9e2f-3a4b5c6d7e8f'
const NOT_IDS = ['', 'batch', `${ID} `, `${ID}0`, `x${ID}`, ID.replaceAll('-', '')]

function requestWith(parts: { id?: string; key?: string | string[] }) {
  return {
    params: { id: parts.id },
    headers: { 'idempotency-key': parts.key },
  } as unknown as FastifyRequest
}

function refusal(run: () => unknown) {
  try {
    run()
  } catch (error) {
    assert.instanceOf(error, CaptureError)
    return { code: error.code, status: error.statusCode }
  }
  return assert.fail('expected a refusal')
}

describe('request', () => {
  test('a path ID is returned as given, and anything else is refused', () => {
    assert.strictEqual(pathId(requestWith({ id: ID })), ID)
    for (const id of NOT_IDS) {
      const refused = refusal(() => pathId(requestWith({ id })))
      assert.deepEqual(refused, { code: 'invalid_id', status: 400 }, id)
    }
  })

  test('a command needs one idempotency key that is an ID', () => {
    assert.strictEqual(commandKey(requestWith({ key: ID })), ID)
    for (const key of [undefined, [ID], ...NOT_IDS]) {
      const refused = refusal(() => commandKey(requestWith({ key })))
      assert.deepEqual(refused, { code: 'idempotency_key_required', status: 400 }, String(key))
    }
  })
})
