import { randomUUID } from 'node:crypto'
import type { Socket } from 'node:net'
import fastify from 'fastify'
import { testId } from '@invimport/contracts/testing'
import { deferred, sha256Hex, testCleanup, type TestHooks } from '@invimport/test-kit'
import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import {
  fakeBlobStore,
  fakeMediaBatch,
  FAKE_BATCH,
  FAKE_BINDING,
  photoDigest,
  photoIds,
} from '#test/support/fake-media-batch.ts'
import type { BlobStore } from './blobs/blob-store.service.ts'
import { FETCH_CONNECTION_MS, type DatasheetSources } from './fetch/datasheet-fetch.service.ts'
import { FetchRefusal } from './fetch/fetch-refusal.ts'
import { registerMediaRoutes } from './routes.ts'

useSystemClock()

const { evidence, original, preview } = photoIds(1)
const PAGE_DIGEST = sha256Hex(Buffer.from('page'))
const LOT = testId('a', 1)
const DATASHEET_URL = 'https://maker.example/res.pdf'
/** The server's own limit on a silent connection; `api/server.ts` has 10 s. */
const USUAL_MS = 100
const CONFIG = {
  ...FAKE_BINDING,
  origin: 'http://127.0.0.1:4310',
  credentialRef: 'file' as const,
  apiKey: 'token',
}
const MEDIA = `/api/v1/batches/${FAKE_BATCH}/media`

/** The media routes over a batch of one photo, with each blob's bytes its own digest. */
function routes({
  configured = true,
  lots = [],
  datasheets,
}: { configured?: boolean; lots?: string[]; datasheets?: DatasheetSources } = {}) {
  const verified: string[] = []
  const store = {
    read: async (digest: string) => Buffer.from(digest),
    verify: async (digest: string) => {
      verified.push(digest)
      return { reusedVerification: false }
    },
  } as unknown as BlobStore
  const { pool } = fakeMediaBatch({
    lots,
    routes: [
      {
        match: /^select "blob_digest", "version_id" from "media_preview"/,
        reply: (values) =>
          values.includes(preview) ? [[Buffer.from(PAGE_DIGEST, 'hex'), original]] : [],
      },
    ],
  })
  const app = fastify()
  registerMediaRoutes(
    app,
    pool,
    configured ? CONFIG : { ...CONFIG, credentialRef: 'unconfigured', apiKey: undefined },
    store,
    undefined,
    datasheets,
  )
  return { app, verified }
}

/** Fetch PDF behind a real listener, with a maker's site that replies when it is told to. */
async function fetchServer(t: TestHooks) {
  const { store, sizes } = fakeBlobStore()
  const db = fakeMediaBatch({ lots: [LOT], routes: [sizes] })
  const [asked, site] = [deferred<void>(), deferred<Buffer>()]
  const app = fastify({ connectionTimeout: USUAL_MS, requestTimeout: USUAL_MS })
  testCleanup(t).after(() => app.close())
  const sockets: Socket[] = []
  app.server.on('connection', (socket) => sockets.push(socket))
  registerMediaRoutes(app, db.pool, CONFIG, store, undefined, {
    researchUrl: async () => DATASHEET_URL,
    fetch: async (url) => {
      asked.resolve()
      return { url, bytes: await site.promise }
    },
  })
  const url = await app.listen({ host: '127.0.0.1', port: 0 })
  const send = (signal?: AbortSignal) =>
    fetch(`${url}${MEDIA}/datasheets`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID() },
      body: JSON.stringify({ lot_id: LOT, url: DATASHEET_URL }),
      signal,
    })
  return { written: db.written, asked: asked.promise, site, sockets, send }
}

describe('routes', () => {
  test('nothing is served before setup', async () => {
    const response = await routes({ configured: false }).app.inject(MEDIA)

    assert.strictEqual(response.statusCode, 503)
    assert.strictEqual(response.json().code, 'setup_required')
  })

  test('a batch is read by its operator, and a refusal names its code', async () => {
    const { app } = routes()
    const read = await app.inject(MEDIA)
    const missing = await app.inject(`/api/v1/batches/${testId('b', 9)}/media`)
    const malformed = await app.inject('/api/v1/batches/first/media')

    assert.strictEqual(read.json().evidence[0].id, evidence)
    assert.deepEqual([missing.statusCode, missing.json().code], [404, 'not_found'])
    assert.deepEqual([malformed.statusCode, malformed.json().code], [400, 'invalid_id'])
  })

  test('an original is a download the browser never opens', async () => {
    const response = await routes().app.inject(`${MEDIA}/versions/${original}`)

    assert.strictEqual(response.body, photoDigest(1))
    assert.deepInclude(response.headers, {
      'content-type': 'application/octet-stream',
      'content-disposition': `attachment; filename="${original}.bin"`,
      'content-security-policy': "default-src 'none'; sandbox",
    })
  })

  test('a page already held is checked on disk and not sent again', async () => {
    const { app, verified } = routes()
    const url = `${MEDIA}/previews/${preview}`
    const sent = await app.inject(url)
    const held = await app.inject({ url, headers: { 'if-none-match': `"${PAGE_DIGEST}"` } })

    assert.deepEqual([sent.statusCode, sent.body], [200, PAGE_DIGEST])
    assert.deepInclude(sent.headers, { etag: `"${PAGE_DIGEST}"`, 'content-type': 'image/png' })
    assert.deepEqual([held.statusCode, held.body], [304, ''])
    assert.deepEqual(verified, [PAGE_DIGEST])
  })

  test('a size that does not exist is refused, not served full', async () => {
    const response = await routes().app.inject(`${MEDIA}/previews/${preview}?size=huge`)

    assert.deepEqual([response.statusCode, response.json().code], [400, 'invalid_size'])
  })

  test('a removal is previewed for distinct photos', async () => {
    const { app } = routes()
    const impact = (ids: string) => app.inject(`${MEDIA}/removal-impact?evidence_ids=${ids}`)

    assert.deepEqual((await impact(evidence)).json().evidence_ids, [evidence])
    for (const ids of ['', `${evidence},${evidence}`, 'first']) {
      assert.strictEqual((await impact(ids)).statusCode, 400)
    }
  })

  test('Fetch PDF is not offered without Processing, whose Research has the address', async () => {
    const response = await routes().app.inject({
      method: 'POST',
      url: `${MEDIA}/datasheets`,
      payload: { lot_id: testId('a', 1), url: 'https://maker.example/a.pdf' },
      headers: { 'idempotency-key': testId('8', 1) },
    })

    assert.deepEqual([response.statusCode, response.json().code], [503, 'processing_unavailable'])
  })

  test('a refused fetch says what the operator can do', async () => {
    const lot = testId('a', 1)
    const url = 'https://maker.example/a.pdf'
    const { app } = routes({
      lots: [lot],
      datasheets: {
        researchUrl: async () => url,
        fetch: () => Promise.reject(new FetchRefusal('datasheet_redirected')),
      },
    })
    const response = await app.inject({
      method: 'POST',
      url: `${MEDIA}/datasheets`,
      payload: { lot_id: lot, url },
      headers: { 'idempotency-key': testId('8', 1) },
    })

    assert.strictEqual(response.statusCode, 409)
    assert.strictEqual(response.json().code, 'datasheet_redirected')
  })

  test('an upload without its revision or a printable label is refused', async () => {
    const { app } = routes()
    const upload = async (headers: Record<string, string>) => {
      const response = await app.inject({
        method: 'POST',
        url: `${MEDIA}/originals`,
        payload: Buffer.from('%PDF-1.7'),
        headers: {
          'content-type': 'application/octet-stream',
          'idempotency-key': testId('8', 1),
          'x-intake-media-revision': '4',
          'x-intake-media-label': 'Datasheet',
          ...headers,
        },
      })
      return [response.statusCode, response.json().code]
    }

    // An acceptable upload reaches the batch, which has moved on.
    assert.deepEqual(await upload({ 'x-intake-media-revision': '3' }), [412, 'revision_conflict'])
    for (const revision of ['four', '9223372036854775808']) {
      assert.deepEqual(await upload({ 'x-intake-media-revision': revision }), [
        400,
        'invalid_upload',
      ])
    }
    for (const label of ['%', '%20', '%0A', 'a'.repeat(257)]) {
      assert.deepEqual(await upload({ 'x-intake-media-label': label }), [
        400,
        'invalid_upload_label',
      ])
    }
  })

  test('a slow site’s refusal still reaches the browser', async (t) => {
    const { asked, site, sockets, send } = await fetchServer(t)

    const reply = send()
    await asked
    assert.strictEqual(sockets[0].timeout, FETCH_CONNECTION_MS)
    // Longer than the server lets an unheld connection be silent.
    setTimeout(() => site.reject(new FetchRefusal('datasheet_timed_out')), USUAL_MS * 4)

    const answer = await reply
    assert.strictEqual(answer.status, 409)
    assert.include(await answer.text(), 'datasheet_timed_out')
  })

  test('the file is still kept when the browser has gone', async (t) => {
    const { asked, site, sockets, send, written } = await fetchServer(t)
    const page = new AbortController()

    const reply = send(page.signal)
    await asked
    page.abort()
    await expect(reply).rejects.toThrow('aborted')
    await expect.poll(() => sockets[0].destroyed).toBe(true)
    site.resolve(Buffer.from('%PDF-1.7 fetched'))

    // The receipt a repeat of the command would be answered with.
    await expect.poll(() => written('idempotency_record')).toHaveLength(1)
    assert.lengthOf(written('media_evidence'), 1)
  })
})
