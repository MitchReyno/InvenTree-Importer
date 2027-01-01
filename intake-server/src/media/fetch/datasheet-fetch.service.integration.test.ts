import { randomUUID } from 'node:crypto'
import Fastify from 'fastify'
import type { MediaReceiptDto, MediaSnapshotDto } from '@invimport/contracts'
import { deferred, sha256Hex } from '@invimport/test-kit'
import { assert, describe, expect, test } from 'vitest'
import { registerMediaRoutes } from '#/media/routes.ts'
import { currentDatasheetUrl } from '#/processing/research-datasheet.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { researchDatasheet } from '#test/support/research-datasheet.ts'
import { decided, res0144, stageFixture } from '#test/support/stage-preparation.ts'
import { fetchDatasheet } from './datasheet-fetch.service.ts'
import { FetchRefusal } from './fetch-refusal.ts'
import type { ManualFixture } from '#test/support/manual.ts'

useSystemClock()

const URL_ = 'https://maker.example/res.pdf'
const PDF = Buffer.from('%PDF-1.7 fetched')

async function fetched(fixture: ManualFixture, batchId: string, lotId: string, url = URL_) {
  const receipt = (await fetchDatasheet(
    fixture.api.pool,
    fixture.config,
    fixture.store!,
    {
      researchUrl: currentDatasheetUrl,
      fetch: async (given) => ({ url: given, bytes: PDF }),
    },
    batchId,
    randomUUID(),
    { lot_id: lotId, url },
  )) as MediaReceiptDto
  return { receipt }
}

async function media(fixture: ManualFixture, batchId: string) {
  return (await fixture.http(`/batches/${batchId}/media`)).value as MediaSnapshotDto
}

/** A batch whose first lot's Research found a datasheet address. */
async function researched(fixture: ManualFixture) {
  const { batchId, lots } = await decided(fixture, 'fill_gaps_1')
  await researchDatasheet(fixture, batchId, lots[0], { url: URL_ })
  return { batchId, lots }
}

describe('datasheet-fetch.service', () => {
  test('the lot’s current Research address is fetched into the batch, with its source', async (t) => {
    const fixture = await stageFixture(t, res0144())
    const { batchId, lots } = await researched(fixture)
    const [a, b] = lots

    const { receipt } = await fetched(fixture, batchId, a)

    const { evidence } = await media(fixture, batchId)
    const kept = evidence.find((item) => item.id === receipt.evidence_id)!
    assert.deepInclude(kept, { label: 'res.pdf', linked_subject_ids: [] })
    assert.strictEqual(kept.fetched_from?.url, URL_)
    assert.strictEqual(kept.versions[0].digest, sha256Hex(PDF))
    // The other lot's Research found nothing.
    await expect(fetched(fixture, batchId, b)).rejects.toMatchObject({
      code: 'datasheet_url_changed',
    })
  })

  test('the route keeps one copy a key, and a retry answers with it', async (t) => {
    const fixture = await stageFixture(t, res0144())
    const { batchId, lots } = await researched(fixture)
    const app = Fastify()
    registerMediaRoutes(app, fixture.api.pool, fixture.config, fixture.store!, undefined, {
      researchUrl: currentDatasheetUrl,
      fetch: async (given) => ({ url: given, bytes: PDF }),
    })
    const key = randomUUID()
    const send = () =>
      app.inject({
        method: 'POST',
        url: `/api/v1/batches/${batchId}/media/datasheets`,
        payload: { lot_id: lots[0], url: URL_ },
        headers: { 'idempotency-key': key },
      })

    const [first, again] = [await send(), await send()]

    assert.strictEqual(first.statusCode, 200, first.body)
    assert.strictEqual(again.json().evidence_id, first.json().evidence_id)
    const { evidence } = await media(fixture, batchId)
    assert.lengthOf(
      evidence.filter((item) => item.fetched_from),
      1,
    )
  })

  test('a repeat sent while the first still runs keeps one copy, whichever ends first', async (t) => {
    const fixture = await stageFixture(t, res0144())
    const { batchId, lots } = await researched(fixture)
    const key = randomUUID()
    const sites = [deferred<Buffer>(), deferred<Buffer>(), deferred<Buffer>()]
    const [first, second, third] = sites.map(({ promise }) => {
      const asked = deferred<void>()
      const receipt = fetchDatasheet(
        fixture.api.pool,
        fixture.config,
        fixture.store!,
        {
          researchUrl: currentDatasheetUrl,
          fetch: async (url) => {
            asked.resolve()
            return { url, bytes: await promise }
          },
        },
        batchId,
        key,
        { lot_id: lots[0], url: URL_ },
      ) as Promise<MediaReceiptDto>
      return { receipt, asked: asked.promise }
    })
    await Promise.all([first.asked, second.asked, third.asked])

    sites[1].resolve(PDF)
    const kept = await second.receipt
    sites[0].resolve(Buffer.from('%PDF-1.7 a later revision'))
    sites[2].reject(new FetchRefusal('datasheet_timed_out'))

    assert.deepEqual(await first.receipt, kept)
    assert.deepEqual(await third.receipt, kept)
    const { evidence } = await media(fixture, batchId)
    assert.lengthOf(
      evidence.filter((item) => item.fetched_from),
      1,
    )
  })

  test('a newer proposal replaces the address, and a corrected outcome leaves none', async (t) => {
    const fixture = await stageFixture(t, res0144())
    const { batchId, lots } = await researched(fixture)
    const [a] = lots
    const current = async () => {
      const client = await fixture.api.pool.connect()
      try {
        return await currentDatasheetUrl(client, a)
      } finally {
        client.release()
      }
    }

    assert.strictEqual(await current(), URL_)
    await researchDatasheet(fixture, batchId, a, { url: `${URL_}?rev=2` })
    assert.strictEqual(await current(), `${URL_}?rev=2`)
    await fixture.db.pool.query(
      'UPDATE processing_match SET outcome_revision=outcome_revision+1 WHERE lot_id=$1',
      [a],
    )
    assert.isUndefined(await current())
  })
})
