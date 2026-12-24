import fastify from 'fastify'
import { testId } from '@invimport/contracts/testing'
import { sha256Hex } from '@invimport/test-kit'
import { assert, describe, test } from 'vitest'
import {
  fakeMediaBatch,
  FAKE_BATCH,
  FAKE_BINDING,
  photoDigest,
  photoIds,
} from '#test/support/fake-media-batch.ts'
import type { BlobStore } from './blobs/blob-store.service.ts'
import type { DatasheetSources } from './fetch/datasheet-fetch.service.ts'
import { FETCH_REFUSALS, FetchRefusal } from './fetch/fetch-refusal.ts'
import { registerMediaRoutes } from './routes.ts'

const { evidence, original, preview } = photoIds(1)
const PAGE_DIGEST = sha256Hex(Buffer.from('page'))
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
    {
      ...FAKE_BINDING,
      origin: 'http://127.0.0.1:4310',
      credentialRef: configured ? 'file' : 'unconfigured',
      ...(configured ? { apiKey: 'token' } : {}),
    },
    store,
    undefined,
    datasheets,
  )
  return { app, verified }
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
    assert.deepInclude<object>(response.json(), {
      code: 'datasheet_redirected',
      message: FETCH_REFUSALS.datasheet_redirected,
    })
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
})
