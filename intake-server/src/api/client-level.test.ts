import type { FastifyReply, FastifyRequest } from 'fastify'
import { assert, describe, test } from 'vitest'
import {
  CLIENT_LEVEL,
  CLIENT_LEVEL_HEADER,
  HISTORY_HEADER,
  UPDATE_REQUIRED_HEADER,
} from '@invimport/contracts'
import {
  hasMismatchedHistory,
  markOutdatedWrite,
  outdatedWrite,
  readsOnly,
  refuseOutdatedClient,
  replaysReceipts,
  UPDATE_REQUIRED_MESSAGE,
  writeCurrent,
} from './client-level.ts'

const HISTORY = '11111111-1111-4111-8111-111111111111'
const OTHER_HISTORY = '22222222-2222-4222-8222-222222222222'
const current = { [CLIENT_LEVEL_HEADER]: String(CLIENT_LEVEL), [HISTORY_HEADER]: HISTORY }

function requestStub() {
  return { raw: {} } as FastifyRequest
}

describe('client-level', () => {
  test('a write is current only at the supported level and on the served history', () => {
    assert.isTrue(writeCurrent(current, HISTORY))
    assert.isFalse(writeCurrent({ ...current, [HISTORY_HEADER]: OTHER_HISTORY }, HISTORY))
    assert.isFalse(writeCurrent({ [CLIENT_LEVEL_HEADER]: String(CLIENT_LEVEL) }, HISTORY))
  })

  test('older, newer, missing and differently spelled levels are refused', () => {
    const levels = [
      undefined,
      '',
      String(CLIENT_LEVEL - 1),
      String(CLIENT_LEVEL + 1),
      `0${CLIENT_LEVEL}`,
      ` ${CLIENT_LEVEL}`,
      [String(CLIENT_LEVEL)],
    ]
    for (const level of levels) {
      const headers = { ...current, [CLIENT_LEVEL_HEADER]: level }
      assert.isFalse(writeCurrent(headers, HISTORY), JSON.stringify(level))
    }
  })

  test('without a database the level alone decides', () => {
    assert.isTrue(writeCurrent({ [CLIENT_LEVEL_HEADER]: String(CLIENT_LEVEL) }, undefined))
    assert.isFalse(writeCurrent({}, undefined))
  })

  test('only an explicitly named other history is a mismatch', () => {
    assert.isTrue(hasMismatchedHistory({ [HISTORY_HEADER]: OTHER_HISTORY }, HISTORY))
    assert.isFalse(hasMismatchedHistory({ [HISTORY_HEADER]: HISTORY }, HISTORY))
    assert.isFalse(hasMismatchedHistory({}, HISTORY))
    assert.isFalse(hasMismatchedHistory({ [HISTORY_HEADER]: OTHER_HISTORY }, undefined))
  })

  test('an outdated write is remembered for its own request alone', () => {
    const marked = requestStub()
    const other = requestStub()
    markOutdatedWrite(marked)

    assert.isTrue(outdatedWrite(marked))
    assert.isTrue(outdatedWrite({ raw: marked.raw } as FastifyRequest))
    assert.isFalse(outdatedWrite(other))
  })

  test('only operator chat replays receipts', () => {
    const inbox = '/api/v1/batches/b1/processing/a1/inbox'
    assert.isTrue(replaysReceipts(inbox))
    assert.isTrue(replaysReceipts(`${inbox}?x=1`))
    for (const url of [
      `${inbox}/more`,
      `${inbox}s`,
      `/x${inbox}`,
      '/api/v1/batches/b1/processing/inbox',
      '/api/v1/batches/b1/processing/a1/cancel?next=/inbox',
    ]) {
      assert.isFalse(replaysReceipts(url), url)
    }
  })

  test('only the existing-records lookup is a POST that reads', () => {
    const lookup = '/api/v1/batches/b1/records/existing/lookup'
    assert.isTrue(readsOnly(lookup))
    assert.isTrue(readsOnly(`${lookup}?x=1`))
    for (const url of [
      `${lookup}/more`,
      '/api/v1/batches/b1/records/existing',
      '/api/v1/batches/b1/c1/records/existing/lookup',
      '/api/v1/batches/b1?to=/records/existing/lookup',
    ]) {
      assert.isFalse(readsOnly(url), url)
    }
  })

  test('a refusal is a 409 the browser latches on, naming its request', () => {
    const headers: Record<string, string> = {}
    const sent: { status?: number; body?: unknown } = {}
    const reply = {
      header(name: string, value: string) {
        headers[name] = value
        return reply
      },
      code(status: number) {
        sent.status = status
        return reply
      },
      send(body: unknown) {
        sent.body = body
        return reply
      },
    }
    refuseOutdatedClient(reply as unknown as FastifyReply, 'request-1')

    assert.deepEqual(headers, { [UPDATE_REQUIRED_HEADER]: '1' })
    assert.deepEqual(sent, {
      status: 409,
      body: {
        code: 'update_required',
        message: UPDATE_REQUIRED_MESSAGE,
        recovery: 'refresh',
        correlation_id: 'request-1',
      },
    })
  })
})
