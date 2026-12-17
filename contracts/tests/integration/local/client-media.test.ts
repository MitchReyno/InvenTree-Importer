import { assert } from '@invimport/test-kit/assert'
import { expect, test, vi } from 'vitest'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mediaClient, IntakeRequestError } from '../../../generated/client.ts'
import { CLIENT_LEVEL, READ_LEVEL } from '../../../src/client-level.ts'
import {
  MEDIA_SOURCE_MAX_BYTES,
  isMediaLabel,
  isMediaSourceSize,
  type MediaReceiptDto,
  type MediaSnapshotDto,
} from '../../../src/media.ts'

const id = '10000000-0000-4000-8000-000000000001'
const revision = '9007199254740993'
const bytes = new Uint8Array([0, 255, 128, 195, 40, 1])
const snapshot: MediaSnapshotDto = {
  batch_id: id,
  revision,
  evidence: [],
  attachments: [],
  groups: [],
  derivations: [],
}
const receipt: MediaReceiptDto = {
  status: 'retained',
  batch_id: id,
  evidence_id: id,
  version: {
    id,
    evidence_id: id,
    kind: 'original',
    digest: 'a'.repeat(64),
    byte_size: '6',
    media_type: 'application/octet-stream',
    state: 'queued',
    decoder_build: null,
    recipe: null,
    pages: [],
  },
}

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

test('media facade preserves injected raw bytes, exact revision, UTF-8 label and command headers', async () => {
  const calls: { url: string; init: RequestInit }[] = []
  const client = mediaClient('http://127.0.0.1:4310/base', 'owned-csrf', async (url, init) => {
    calls.push({ url: String(url), init: init! })
    return json(calls.length === 3 ? receipt : snapshot)
  })
  assert.deepEqual(await client.snapshot('batch/é'), snapshot)
  const input = {
    expected_revision: revision,
    change: { kind: 'group' as const, label: 'Packet é' },
  }
  assert.deepEqual(await client.edit(id, input, id), snapshot)
  assert.deepEqual(
    await client.upload('batch/é', revision, 'é label #%?', new Blob([bytes]), id),
    receipt,
  )
  assert.strictEqual(calls[0].url, 'http://127.0.0.1:4310/api/v1/batches/batch%2F%C3%A9/media')
  assert.strictEqual(calls[1].init.body, JSON.stringify(input))
  assert.strictEqual(
    calls[2].url,
    'http://127.0.0.1:4310/api/v1/batches/batch%2F%C3%A9/media/originals',
  )
  assert.strictEqual(calls[2].init.method, 'POST')
  assert.strictEqual(calls[2].init.redirect, 'error')
  assert.ok(calls[2].init.body instanceof ArrayBuffer)
  assert.deepEqual(new Uint8Array(calls[2].init.body), bytes)
  assert.deepEqual(calls[2].init.headers, {
    'content-type': 'application/octet-stream',
    'idempotency-key': id,
    'x-intake-client-level': String(CLIENT_LEVEL),
    'x-intake-read-level': String(READ_LEVEL),
    'x-intake-csrf': 'owned-csrf',
    'x-intake-media-revision': revision,
    'x-intake-media-label': '%C3%A9%20label%20%23%25%3F',
  })
})

test('media refuses empty/oversized sources and invalid metadata before any transport', async () => {
  let sends = 0
  const client = mediaClient('http://127.0.0.1:4310', '', async () => {
    sends++
    return json(receipt)
  })
  for (const blob of [new Blob([]), new Blob([new Uint8Array(MEDIA_SOURCE_MAX_BYTES + 1)])]) {
    await expect(client.upload(id, revision, 'label', blob, id)).rejects.toThrow(
      /invalid_upload_size/,
    )
  }
  for (const value of ['01', '1e3', '9223372036854775808']) {
    await expect(client.upload(id, value, 'label', new Blob([bytes]), id)).rejects.toThrow(
      /invalid_contract/,
    )
  }
  for (const label of ['', '  ', 'bad\nlabel', 'a'.repeat(257)]) {
    await expect(client.upload(id, revision, label, new Blob([bytes]), id)).rejects.toThrow(
      /invalid_upload_label/,
    )
  }
  assert.strictEqual(sends, 0)
})

test('shared upload checks bound size and labels as the client and browser queue apply them', () => {
  assert.strictEqual(isMediaSourceSize(1), true)
  assert.strictEqual(isMediaSourceSize(MEDIA_SOURCE_MAX_BYTES), true)
  assert.strictEqual(isMediaSourceSize(0), false)
  assert.strictEqual(isMediaSourceSize(MEDIA_SOURCE_MAX_BYTES + 1), false)
  assert.strictEqual(isMediaLabel('é'.repeat(256)), true)
  assert.strictEqual(isMediaLabel('packet.png'), true)
  assert.strictEqual(isMediaLabel('pair \ud83d\udcf7.png'), true)
  for (const label of [
    '',
    '  ',
    'bad\nlabel',
    'del\u007f',
    'a'.repeat(257),
    7,
    'lone \ud83d.png',
    'lone \udcf7.png',
  ]) {
    assert.strictEqual(isMediaLabel(label), false)
  }
})

test('media commands/JSON receipts are runtime validated and 409/412 retain typed errors', async () => {
  let sends = 0
  const invalid = mediaClient('http://127.0.0.1:4310', '', async () => {
    sends++
    return json({ ...receipt, private_path: 'forbidden' })
  })
  await expect(
    invalid.edit(id, { expected_revision: '1e3', change: { kind: 'group', label: 'packet' } }, id),
  ).rejects.toThrow(/invalid_contract/)
  assert.strictEqual(sends, 0)
  await expect(invalid.upload(id, revision, 'packet', new Blob([bytes]), id)).rejects.toThrow(
    /invalid_contract/,
  )
  assert.strictEqual(sends, 1)
  for (const status of [409, 412]) {
    const client = mediaClient('http://127.0.0.1:4310', '', async () =>
      json(
        {
          code: 'revision_conflict',
          message: 'Refresh.',
          recovery: 'refresh',
          correlation_id: 'owned',
        },
        status,
      ),
    )
    await expect(client.upload(id, revision, 'packet', new Blob([bytes]), id)).rejects.toSatisfy(
      (value) =>
        ((error) =>
          error instanceof IntakeRequestError &&
          error.status === status &&
          error.code === 'revision_conflict')(value) === true,
    )
  }
})

test('actual HTTP receives one literal binary upload and a JSON receipt', async () => {
  const requests: {
    path: string
    body: Buffer
    headers: Record<string, string | string[] | undefined>
  }[] = []
  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      requests.push({ path: request.url!, body: Buffer.concat(chunks), headers: request.headers })
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(receipt))
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    assert.ok(address && typeof address === 'object')
    const client = mediaClient(`http://127.0.0.1:${address.port}`, 'owned-csrf')
    assert.deepEqual(await client.upload(id, revision, 'é #%?', new Blob([bytes]), id), receipt)
    assert.strictEqual(requests.length, 1)
    assert.strictEqual(requests[0].path, `/api/v1/batches/${id}/media/originals`)
    assert.deepEqual(new Uint8Array(requests[0].body), bytes)
    assert.strictEqual(requests[0].headers['x-intake-media-revision'], revision)
    assert.strictEqual(requests[0].headers['x-intake-media-label'], '%C3%A9%20%23%25%3F')
    assert.strictEqual(requests[0].headers['x-intake-csrf'], 'owned-csrf')
    assert.strictEqual(requests[0].headers['idempotency-key'], id)
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    )
  }
})

test('media uses bounded 45-second deadlines and never retries an uncertain upload', async () => {
  const deadlines: number[] = []
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
    deadlines.push(ms)
    return new AbortController().signal
  })
  let sends = 0
  const failure = new Error('owned_acknowledgement_lost')
  const client = mediaClient('http://127.0.0.1:4310', '', async () => {
    sends++
    throw failure
  })
  await expect(client.upload(id, revision, 'packet', new Blob([bytes]), id)).rejects.toSatisfy(
    (value) => ((error) => error === failure)(value) === true,
  )
  assert.strictEqual(sends, 1)
  assert.deepEqual(deadlines, [45000])
})
