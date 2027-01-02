import { EMPTY_CAPTURE } from './testing/index.ts'
import { assert, expect, test, vi } from 'vitest'
import { createServer } from 'node:http'
import { once } from 'node:events'
import {
  captureClient,
  intakeClient,
  manualClient,
  IntakeRequestError,
} from '../generated/client.ts'
import { compatibleTransport } from './client-policy.ts'
import { CLIENT_LEVEL } from './client-level.ts'
import type { CaptureSnapshot } from '../generated/api.d.ts'

const id = '10000000-0000-4000-8000-000000000001'
const key = '20000000-0000-4000-8000-000000000002'
const snapshot: CaptureSnapshot = {
  ...EMPTY_CAPTURE,
  id,
  source_id: '30000000-0000-4000-8000-000000000003',
  title: 'Synthetic exact packet',
  revision: '9007199254740993',
  archived: false,
  updated_at: '2026-11-01T13:00:00Z',
  actor_id: '40000000-0000-4000-8000-000000000004',
  target_context_id: '50000000-0000-4000-8000-000000000005',
  defaults: { location: { mode: 'clear' } },
  parts: [],
  lots: [],
  observations: [],
  notes: [],
  cursor: { stream_id: '60000000-0000-4000-8000-000000000006', sequence: '9007199254740993' },
}

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

test('typed client keeps encoded root paths, exact scalars and the URL/init injection boundary', async () => {
  const calls: { url: string; init: RequestInit }[] = []
  const transport: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), init: init ?? {} })
    return json(snapshot)
  }
  const client = captureClient('http://127.0.0.1:4310/base-path', 'csrf-fixture', transport)
  assert.deepEqual(await client.read('packet/é?x=#'), snapshot)
  assert.strictEqual(calls[0].url, 'http://127.0.0.1:4310/api/v1/batches/packet%2F%C3%A9%3Fx%3D%23')
  assert.strictEqual(calls[0].init.method, 'GET')
  assert.strictEqual(calls[0].init.redirect, 'error')
  assert.strictEqual(calls[0].init.body, undefined)
  // Reads name the client level too; only writes are refused for an unsupported one.
  assert.deepEqual(calls[0].init.headers, {
    'x-intake-client-level': String(CLIENT_LEVEL),
  })

  const change = {
    expected_revision: '9007199254740993',
    change: {
      kind: 'lot' as const,
      id,
      quantity: { mode: 'set' as const, value: '9999999999999.999999' },
      location: { mode: 'inherit' as const },
    },
  }
  assert.deepEqual(await client.edit(id, change, key), snapshot)
  assert.strictEqual(calls[1].url, `http://127.0.0.1:4310/api/v1/batches/${id}/edits`)
  assert.strictEqual(calls[1].init.method, 'POST')
  assert.strictEqual(calls[1].init.body, JSON.stringify(change))
  assert.deepEqual(calls[1].init.headers, {
    'content-type': 'application/json',
    'idempotency-key': key,
    'x-intake-client-level': String(CLIENT_LEVEL),
    'x-intake-csrf': 'csrf-fixture',
  })
})

test('request validation refuses malformed commands before transport', async () => {
  let sends = 0
  const client = captureClient('http://127.0.0.1:4310', 'csrf-fixture', async () => {
    sends++
    return json(snapshot)
  })
  const invalid = { title: 'Retained', note: '', actor_id: id }
  await expect(client.create(invalid, key)).rejects.toThrow(/invalid_contract/)
  assert.strictEqual(sends, 0)
})

test('response validation rejects private fields, scalar coercion, malformed and empty bodies', async () => {
  for (const invalid of [
    { ...snapshot, private_key: 'must-not-cross-boundary' },
    { ...snapshot, revision: 9007199254740992 },
    { ...snapshot, defaults: { location: { mode: 'later' } } },
  ]) {
    const client = captureClient('http://127.0.0.1:4310', 'csrf-fixture', async () => json(invalid))
    await expect(client.read(id)).rejects.toThrow(/invalid_contract/)
  }
  for (const body of ['not-json', '']) {
    const client = captureClient(
      'http://127.0.0.1:4310',
      'csrf-fixture',
      async () => new Response(body),
    )
    await expect(client.read(id)).rejects.toThrow(SyntaxError)
  }
})

test('typed error responses retain HTTP status/code, while malformed failures remain invalid', async () => {
  const failure = {
    code: 'revision_conflict',
    message: 'Refresh saved values.',
    recovery: 'refresh',
    correlation_id: 'owned-test',
  }
  const client = captureClient('http://127.0.0.1:4310', 'csrf-fixture', async () =>
    json(failure, 412),
  )
  await expect(client.read(id)).rejects.toSatisfy(
    (value) =>
      ((error) =>
        error instanceof IntakeRequestError &&
        error.status === 412 &&
        error.code === 'revision_conflict')(value) === true,
  )

  const invalid = captureClient('http://127.0.0.1:4310', 'csrf-fixture', async () =>
    json({ ...failure, diagnostic: 'private' }, 500),
  )
  await expect(invalid.read(id)).rejects.toThrow(/invalid_contract/)
  const setup = intakeClient(
    'http://127.0.0.1:4310',
    async () => new Response('unavailable', { status: 503 }),
  )
  await expect(setup.health()).rejects.toSatisfy((error) =>
    /^Error: intake_request_failed$/.test(String(error)),
  )
})

test('manual facade derives its approval path/body and preserves selected recovery keys', async () => {
  const calls: { url: string; init: RequestInit }[] = []
  const accepted = { run_id: id, approval_id: id, preparation_id: id }
  const client = manualClient('http://127.0.0.1:4310', 'csrf-fixture', async (input, init) => {
    calls.push({ url: String(input), init: init ?? {} })
    return json(accepted)
  })
  const approval = {
    preparation_id: id,
    selected_lot_ids: [id],
    expected_plan_sha256: 'a'.repeat(64),
    expected_review_fingerprint: 'b'.repeat(64),
    expected_target_revision: '9007199254740993',
  }
  assert.deepEqual(await client.approve(approval, key), accepted)
  assert.strictEqual(calls[0].url, `http://127.0.0.1:4310/api/v1/preparations/${id}/approvals`)
  assert.strictEqual(calls[0].init.body, JSON.stringify(approval))
  const recovery = { expected_run_revision: '9007199254740993', effect_keys: [id] }
  assert.deepEqual(await client.recover(id, recovery, key), accepted)
  assert.strictEqual(calls[1].url, `http://127.0.0.1:4310/api/v1/runs/${id}/recover`)
  assert.strictEqual(calls[1].init.body, JSON.stringify(recovery))
  assert.strictEqual(new Headers(calls[1].init.headers).get('idempotency-key'), key)
  const said = { expected_run_revision: '9007199254740993', effect_key: id, answer: null }
  assert.deepEqual(await client.recordByHand(id, said, key), accepted)
  assert.strictEqual(calls[2].url, `http://127.0.0.1:4310/api/v1/runs/${id}/hand-record`)
  assert.strictEqual(calls[2].init.body, JSON.stringify(said))
})

test('operation deadlines remain distinct and aborts propagate without retry', async () => {
  const deadlines: number[] = []
  let controller = new AbortController()
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((milliseconds: number) => {
    deadlines.push(milliseconds)
    return controller.signal
  })
  await intakeClient('http://127.0.0.1:4310', async () =>
    json({ status: 'ok', api_version: 'bench-intake-app/1' }),
  ).health()
  await captureClient('http://127.0.0.1:4310', '', async () =>
    json({ batches: [], truncated: false }),
  ).list()
  await manualClient('http://127.0.0.1:4310', '', async () =>
    json({ runs: [], truncated: false }),
  ).activity()
  assert.deepEqual(deadlines, [10000, 10000, 45000])

  controller = new AbortController()
  const abort = new Error('owned_abort')
  let sends = 0
  const client = captureClient('http://127.0.0.1:4310', '', async (_input, init) => {
    sends++
    const signal = init!.signal!
    return new Promise<Response>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      controller.abort(abort)
    })
  })
  await expect(client.create({ title: 'Packet', note: '' }, key)).rejects.toSatisfy(
    (value) => ((error) => error === abort)(value) === true,
  )
  assert.strictEqual(sends, 1)
})

test('original transport failures are not wrapped or retried', async () => {
  const failure = new Error('owned_connection_lost')
  let sends = 0
  const client = captureClient('http://127.0.0.1:4310', '', async () => {
    sends++
    throw failure
  })
  await expect(client.create({ title: 'Packet', note: '' }, key)).rejects.toSatisfy(
    (value) => ((error) => error === failure)(value) === true,
  )
  assert.strictEqual(sends, 1)
})

test('actual HTTP preserves command bytes and redirect refusal never reaches the sink', async () => {
  const requests: {
    method: string
    path: string
    headers: Record<string, string | string[] | undefined>
    body: string
  }[] = []
  let redirect = false
  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      requests.push({
        method: request.method ?? '',
        path: request.url ?? '',
        headers: request.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      })
      if (redirect) {
        response.writeHead(302, { location: '/forbidden-sink' }).end()
        return
      }
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(snapshot))
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    assert.ok(address && typeof address === 'object')
    const client = captureClient(`http://127.0.0.1:${address.port}`, 'owned-csrf')
    const input = {
      expected_revision: '9007199254740993',
      change: { kind: 'batch' as const, title: 'é exact human title' },
    }
    assert.deepEqual(await client.edit(id, input, key), snapshot)
    assert.strictEqual(
      requests[0].body,
      '{"expected_revision":"9007199254740993","change":{"kind":"batch","title":"é exact human title"}}',
    )
    assert.strictEqual(requests[0].method, 'POST')
    assert.strictEqual(requests[0].headers['x-intake-csrf'], 'owned-csrf')
    assert.strictEqual(requests[0].headers['idempotency-key'], key)

    redirect = true
    await expect(client.read(id)).rejects.toThrow(TypeError)
    assert.deepEqual(
      requests.map((request) => request.path),
      [`/api/v1/batches/${id}/edits`, `/api/v1/batches/${id}`],
    )
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    )
  }
})

test('transport compatibility preserves non-JSON bytes rather than decoding them as text', async () => {
  const original = new Uint8Array([0, 255, 128, 195, 40, 1])
  let retained: RequestInit['body']
  const transport = compatibleTransport(async (_url, init) => {
    retained = init?.body
    return new Response(null, { status: 204 })
  })
  await transport(
    new Request('http://127.0.0.1:4310/owned-binary-fixture', {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: original,
    }),
  )
  assert.ok(retained instanceof ArrayBuffer)
  assert.deepEqual(new Uint8Array(retained), original)
})

test('a stock_field_changed refusal keeps the fields it names', async () => {
  const failure = {
    code: 'stock_field_changed',
    message: 'Capture request could not be accepted.',
    recovery: 'none',
    correlation_id: 'owned-test',
    fields: ['tags', 'price'],
  }
  const client = captureClient('http://127.0.0.1:4310', 'csrf-fixture', async () =>
    json(failure, 409),
  )
  await expect(client.read(id)).rejects.toSatisfy(
    (value) =>
      ((error) =>
        error instanceof IntakeRequestError &&
        error.code === 'stock_field_changed' &&
        JSON.stringify(error.fields) === '["tags","price"]')(value) === true,
  )
})
