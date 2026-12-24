import { randomUUID } from 'node:crypto'
import { testId } from '@invimport/contracts/testing'
import type { MediaReceiptDto } from '@invimport/contracts'
import { sha256Hex } from '@invimport/test-kit'
import { assert, describe, expect, test } from 'vitest'
import { MANUAL_WALL_START, manualClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import {
  fakeBlobStore,
  fakeMediaBatch,
  FAKE_BATCH,
  type FakeMediaBatch,
} from '#test/support/fake-media-batch.ts'
import { fetchDatasheet, fetchedLabel } from './datasheet-fetch.service.ts'
import { FetchRefusal } from './fetch-refusal.ts'

useSystemClock()

const LOT = testId('a', 1)
const RETIRED = testId('a', 2)
const URL_ = 'https://maker.example/docs/BC547%20B.pdf?rev=2'
const PDF = Buffer.from('%PDF-1.7 datasheet')

interface Fetch {
  batch?: FakeMediaBatch
  lot?: string
  /** Research's address at each read of it. */
  research?: (string | undefined)[]
  fetch?: () => Promise<Buffer>
  key?: string
}

function fetching({ batch = {}, lot = LOT, research = [URL_], fetch, key }: Fetch = {}) {
  const { store, sizes, published } = fakeBlobStore()
  const db = fakeMediaBatch({
    lots: [LOT, RETIRED],
    retiredLots: [RETIRED],
    ...batch,
    routes: [sizes, ...(batch.routes ?? [])],
  })
  const statements: (string | undefined)[] = []
  const reads = [...research]
  const receipt = fetchDatasheet(
    db.pool,
    db.binding,
    store,
    {
      researchUrl: async () => (reads.length > 1 ? reads.shift() : reads[0]),
      fetch: async (url) => {
        statements.push(db.queries.at(-1)?.text)
        return { url, bytes: await (fetch?.() ?? PDF) }
      },
    },
    FAKE_BATCH,
    key ?? randomUUID(),
    { lot_id: lot, url: URL_ },
  )
  return { ...db, published, statements, receipt: receipt as Promise<MediaReceiptDto> }
}

describe('datasheet-fetch.service', () => {
  test('the PDF is retained like an upload, with where and when it was fetched', async (t) => {
    useClock(t, manualClock().clock)
    const { receipt, written, published, statements } = fetching()

    const { version } = await receipt

    assert.deepEqual(published, [PDF])
    assert.deepInclude(version, { digest: sha256Hex(PDF), kind: 'original', state: 'queued' })
    assert.deepInclude(written('media_evidence')[0], {
      label: 'BC547 B.pdf',
      source_url: URL_,
    })
    const fetchedAt = written('media_evidence')[0]!.fetched_at
    assert.strictEqual(new Date(fetchedAt as string).getTime(), MANUAL_WALL_START)
    assert.lengthOf(written('media_decode_command'), 1)
    assert.lengthOf(written('media_subject_link'), 0)
    // No transaction is open while another server is waited for.
    assert.deepEqual(statements, ['ROLLBACK'])
  })

  test('only the address Research has on the lot now is fetched', async () => {
    for (const research of [[undefined], ['https://maker.example/other.pdf']]) {
      const { receipt, statements } = fetching({ research })

      await expect(receipt).rejects.toMatchObject({ code: 'datasheet_url_changed' })
      assert.deepEqual(statements, [])
    }
  })

  test('an address that changed while it was fetched keeps nothing', async () => {
    const { receipt, published } = fetching({ research: [URL_, 'https://maker.example/new.pdf'] })

    await expect(receipt).rejects.toMatchObject({ code: 'datasheet_url_changed' })
    assert.deepEqual(published, [])
  })

  test('a lot or batch that can’t take the file is refused before any request', async () => {
    const photos = Array.from({ length: 200 }, (_, n) => ({ n: n + 1 }))

    for (const [given, code] of [
      [{ lot: RETIRED }, 'lot_retired'],
      [{ lot: testId('a', 9) }, 'not_found'],
      [{ batch: { archived: true } }, 'batch_archived'],
      [{ batch: { photos } }, 'media_capacity'],
    ] as const) {
      const { receipt, statements } = fetching(given)
      await expect(receipt).rejects.toMatchObject({ code })
      assert.deepEqual(statements, [], code)
    }
  })

  test('a refused fetch keeps nothing and gives its reason', async () => {
    const { receipt, published, written } = fetching({
      fetch: () => Promise.reject(new FetchRefusal('datasheet_not_pdf')),
    })

    await expect(receipt).rejects.toMatchObject({ statusCode: 409, code: 'datasheet_not_pdf' })
    assert.deepEqual([published, written('idempotency_record')], [[], []])
  })

  test('a repeated command gives its first answer without fetching again', async () => {
    const key = randomUUID()
    const first = fetching({ key })
    const receipt = await first.receipt
    const [kept] = first.written('idempotency_record')
    const again = fetching({
      key,
      research: [undefined],
      batch: {
        routes: [
          {
            match: 'from "idempotency_record"',
            reply: () => [[kept!.semantic_bytes, kept!.semantic_digest, kept!.response_bytes]],
          },
        ],
      },
    })

    assert.deepEqual(await again.receipt, receipt)
    assert.deepEqual(again.statements, [])
  })

  test('the file is named after its address, or its site', () => {
    assert.strictEqual(fetchedLabel(URL_), 'BC547 B.pdf')
    assert.strictEqual(fetchedLabel('https://maker.example/a%zz.pdf'), 'a%zz.pdf')
    assert.strictEqual(fetchedLabel('https://maker.example/a%0A.pdf'), 'maker.example')
    assert.strictEqual(fetchedLabel('https://maker.example/'), 'maker.example')
  })
})
