import { assert, describe, expect, onTestFinished, test } from 'vitest'
import { CLIENT_LEVEL, CLIENT_LEVEL_HEADER, READ_LEVEL, READ_LEVEL_HEADER } from './client-level.ts'
import {
  compatibleTransport,
  contractMiddleware,
  IntakeRequestError,
  successfulData,
} from './client-policy.ts'
import { bootstrapReply, errorReply, healthReply } from './testing/server.ts'

const ORIGIN = 'http://127.0.0.1:1'
const HEALTH = '/api/v1/health'
const DEFAULTS = '/api/v1/batch-defaults'
const UPDATE = { expected_revision: '0', location_pk: '4', supplier_pk: null }

type Middleware = ReturnType<typeof contractMiddleware>
type RequestStep = Parameters<NonNullable<Middleware['onRequest']>>[0]
type ResponseStep = Parameters<NonNullable<Middleware['onResponse']>>[0]

/** The request as the middleware sends it on. */
const outgoing = (path: string, init: RequestInit = {}, csrfToken?: string) =>
  contractMiddleware(csrfToken).onRequest!({
    request: new Request(ORIGIN + path, init),
    schemaPath: path,
  } as RequestStep) as Promise<Request>

/** Gives the middleware a reply to a read of `path`. */
const incoming = async (path: string, body: unknown, status = 200) =>
  contractMiddleware().onResponse!({
    request: new Request(ORIGIN + path),
    response: new Response(JSON.stringify(body), { status }),
    schemaPath: path,
  } as ResponseStep)

describe('client-policy', () => {
  describe('a request', () => {
    test('names the levels this build speaks, and its token only when it writes', async () => {
      const read = await outgoing(HEALTH, {}, 'token')
      const write = await outgoing(
        DEFAULTS,
        { method: 'PUT', body: JSON.stringify(UPDATE) },
        'token',
      )

      for (const { headers } of [read, write]) {
        assert.strictEqual(headers.get(CLIENT_LEVEL_HEADER), String(CLIENT_LEVEL))
        assert.strictEqual(headers.get(READ_LEVEL_HEADER), String(READ_LEVEL))
      }
      assert.isNull(read.headers.get('x-intake-csrf'))
      assert.strictEqual(write.headers.get('x-intake-csrf'), 'token')
      assert.deepEqual(await write.json(), UPDATE)
    })

    test('is refused before it is sent when its body or route is not in the contract', async () => {
      const update = (body: object) =>
        outgoing(DEFAULTS, { method: 'PUT', body: JSON.stringify(body) })

      await update(UPDATE)
      await expect(update({ ...UPDATE, location_pk: 4 })).rejects.toThrow('invalid_contract')
      await expect(outgoing('/api/v1/unknown')).rejects.toThrow('unregistered_client_operation')
    })

    test('for an upload carries raw bytes, sent as application/octet-stream alone', async () => {
      const upload = (type: string) =>
        outgoing('/api/v1/batches/{batchId}/media/originals', {
          method: 'POST',
          body: 'bytes',
          headers: { 'content-type': type },
        })

      assert.strictEqual(await (await upload('application/octet-stream')).text(), 'bytes')
      await expect(upload('image/png')).rejects.toThrow('invalid_contract')
    })

    test('ends when its caller ends it, with the caller’s reason', async () => {
      const caller = new AbortController()
      const { signal } = await outgoing(HEALTH, { signal: caller.signal })

      assert.isFalse(signal.aborted)
      caller.abort('closed')
      assert.isTrue(signal.aborted)
      assert.strictEqual(signal.reason, 'closed')
    })

    test('ends the same way in a browser that cannot join two signals', async () => {
      const any = AbortSignal.any
      onTestFinished(() => {
        AbortSignal.any = any
      })
      Object.assign(AbortSignal, { any: undefined })
      const caller = new AbortController()
      const ended = await outgoing(HEALTH, { signal: AbortSignal.abort('gone') })
      const open = await outgoing(HEALTH, { signal: caller.signal })

      assert.strictEqual(ended.signal.reason, 'gone')
      assert.isFalse(open.signal.aborted)
      caller.abort('closed')
      assert.strictEqual(open.signal.reason, 'closed')
    })
  })

  describe('a reply', () => {
    test('must be the one its route promises', async () => {
      await incoming(HEALTH, healthReply())
      await expect(incoming(HEALTH, { ...healthReply(), extra: 1 })).rejects.toThrow(
        'invalid_contract',
      )
      await expect(incoming(HEALTH, bootstrapReply())).rejects.toThrow('invalid_contract')
    })

    test('that refuses says why, with what the refusal names', async () => {
      const refusal = {
        ...errorReply('stock_field_changed', 'Changed since it was read', 'refresh'),
        step_id: 'step-1',
        fields: ['batch'],
        problems: [{ field: 'providers', code: 'no_provider' }],
      }
      const failure = await incoming(DEFAULTS, refusal, 409).then(
        () => assert.fail('a refusal must throw'),
        (error: unknown) => error,
      )

      assert.instanceOf(failure, IntakeRequestError)
      assert.deepInclude(failure as IntakeRequestError, {
        status: 409,
        code: 'stock_field_changed',
        message: 'stock_field_changed',
        stepId: 'step-1',
        fields: ['batch'],
        problems: [{ field: 'providers', code: 'no_provider' }],
      })
    })

    test('that refuses in a shape of its own is not read as a refusal', async () => {
      await expect(incoming(DEFAULTS, { code: 'busy' }, 409)).rejects.toThrow(/^invalid_contract$/)
    })

    test('to a set-up read that fails says only that it failed', async () => {
      const refusal = errorReply('busy', 'Busy', 'wait')

      await expect(incoming(HEALTH, refusal, 503)).rejects.toThrow('intake_request_failed')
      await expect(incoming(DEFAULTS, refusal, 503)).rejects.toThrow('busy')
    })
  })

  describe('compatibleTransport', () => {
    /** What a transport is called with for `input`. */
    async function sent(input: RequestInfo | URL, init?: RequestInit) {
      const calls: Parameters<typeof fetch>[] = []
      const transport = compatibleTransport(async (...call) => {
        calls.push(call)
        return new Response()
      })
      await transport(input, init)
      return calls[0]
    }

    test('gives a URL and plain options, whichever way it was called', async () => {
      const init = {
        method: 'POST',
        body: '{"a":1}',
        headers: { 'content-type': 'Application/JSON; charset=utf-8' },
      }

      for (const [url, options] of [
        await sent(ORIGIN + HEALTH, init),
        await sent(new Request(ORIGIN + HEALTH, init)),
      ]) {
        assert.strictEqual(String(url), ORIGIN + HEALTH)
        assert.instanceOf(url, URL)
        assert.deepInclude(options, { method: 'POST', body: '{"a":1}' })
      }
    })

    test('keeps any other body as bytes, and none as none', async () => {
      const bytes = new Uint8Array([0xff, 0xfe, 0x00])
      const [, upload] = await sent(ORIGIN, { method: 'POST', body: bytes })
      const [, read] = await sent(ORIGIN)

      assert.deepEqual(new Uint8Array(upload!.body as ArrayBuffer), bytes)
      assert.isUndefined(read!.body)
    })
  })

  test('a result with no data is not a success', async () => {
    assert.strictEqual(await successfulData(Promise.resolve({ data: null })), null)
    await expect(successfulData(Promise.resolve({}))).rejects.toThrow('invalid_contract')
  })
})
