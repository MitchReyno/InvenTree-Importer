import { assert, describe, test, type TestContext } from 'vitest'
import { INVENTREE_UPLOAD_LIMIT_BYTES } from '@invimport/contracts/media'
import { transaction } from '#/db/database.ts'
import { sha256 } from '#/digest.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { storedArchive } from '#test/support/evidence-archives.ts'
import { orderEffectsFixture } from '#test/support/order-effects.ts'
import { reserveWithFiles } from '#test/support/record-files-sent.ts'
import { orderLastRead } from '#/execution/effects/order-last-read.service.ts'
import { roundFiles } from './due-files.service.ts'
import { buildArchive, decodeEvidenceArchive } from './evidence-archive.ts'

useSystemClock()

const PHOTO = Buffer.from('a photo of the bags')
/** With the photo, a zip just under InvenTree's upload limit. */
const INVOICE = Buffer.alloc(INVENTREE_UPLOAD_LIMIT_BYTES - 1024, 'the invoice')

describe('the archive of a round’s order', () => {
  async function world(t: TestContext) {
    const f = await orderEffectsFixture(t)
    const { pool } = f.fixture.db
    const archiveOf = (files: Record<string, Buffer>) => storedArchive(f.base, files)

    /** One approved and applied round of the batch's order, whose files are still to be sent. */
    async function round(
      lot: 'a' | 'b',
      archive: Awaited<ReturnType<typeof storedArchive>>,
      earlier?: string,
    ) {
      const order = earlier
        ? { prior: await f.run(earlier).prior(), status: 'placed' as const }
        : {}
      const run = await reserveWithFiles(
        f.base,
        { operations: [f.stock(lot)], purchaseOrder: f.order({ ...order, lots: { [lot]: {} } }) },
        {},
        archive,
      )
      assert.strictEqual((await f.apply(run.runId)).state, 'settled_complete')
      /** Why each of the order's own files isn't attached. */
      const reasons = async () =>
        Object.fromEntries(
          (await run.files())
            .filter(({ recordModel }) => recordModel === 'purchaseorder')
            .map(({ purpose, state }) => [purpose, state.reason]),
        )
      return { ...run, reasons }
    }

    /** The zips InvenTree has on orders. */
    async function zips() {
      const { rows } = await pool.query<{ filename: string; bytes: Buffer; comment: string }>(
        `SELECT filename, bytes, comment FROM fake_part_attachment
         WHERE model_type='purchaseorder' AND filename LIKE '%.zip' ORDER BY pk`,
      )
      return rows
    }
    const uploads = async () => (await f.requests('POST', '/api/attachment/')).length

    type Round = Awaited<ReturnType<typeof round>>
    /** What a round's page is told of its archive. */
    async function page({ runId, plan }: Round) {
      const states = await f.states(runId)
      const { files, archiveHeldAlready: held } = await transaction(pool, (client) =>
        roundFiles(client, runId, plan, states),
      )
      return { archive: files.find(({ purpose }) => purpose === 'archive')?.reason, held }
    }

    /** Makes the zip's upload go wrong, once the order has its provenance file. */
    const failingZip =
      ({ reasons }: Round, fault: Parameters<typeof f.fixture.fake.fault>[0]) =>
      async (phase: string, kind: string) => {
        const { provenance } = await reasons()
        if (phase === 'intent_committed' && kind === 'upload' && provenance === null) {
          await f.fixture.fake.fault(fault)
        }
      }
    return { f, archiveOf, round, zips, uploads, page, failingZip }
  }

  test('an order gets its provenance file and one zip of the evidence, and no second for the same', async (t) => {
    const { f, archiveOf, round, zips, uploads } = await world(t)
    const list = await archiveOf({ 'bag.jpg': PHOTO, 'invoice.pdf': INVOICE })

    const first = await round('a', list)
    assert.deepEqual(await first.send(), { ended: 'sent' })

    assert.deepEqual(await first.reasons(), { provenance: null, archive: null })
    const [zip] = await zips()
    const decoded = decodeEvidenceArchive(list.bytes, list.digest.toString('hex'))
    const built = await buildArchive(decoded, (digest) => f.fixture.store!.read(digest))
    assert.isTrue(zip!.bytes.equals(built))
    assert.isEmpty(decoded.left_out)
    assert.isAbove(built.length, INVENTREE_UPLOAD_LIMIT_BYTES - 1024)
    assert.strictEqual(zip!.filename, `evidence-${sha256(built).toString('hex').slice(0, 12)}.zip`)
    assert.match(zip!.comment, /^Import evidence: .+ the import was made from$/)

    const second = await round('b', list, first.runId)
    await second.send()
    assert.deepEqual(await second.reasons(), { provenance: null })
    assert.lengthOf(await zips(), 1)
    const sent = await uploads()
    await second.send()
    assert.strictEqual(await uploads(), sent, 'nothing more is due')
  })

  test('a round with other evidence sends its own beside the first', async (t) => {
    const { archiveOf, round, zips } = await world(t)
    const first = await round('a', await archiveOf({ 'bag.jpg': PHOTO }))
    await first.send()

    const second = await round(
      'b',
      await archiveOf({ 'bag.jpg': PHOTO, 'invoice.pdf': INVOICE }),
      first.runId,
    )
    await second.send()

    assert.deepEqual(await second.reasons(), { provenance: null, archive: null })
    assert.lengthOf(await zips(), 2)
  })

  for (const [finder, name] of [
    ['first', 'trying again'],
    ['second', 'the next round with the same evidence'],
  ] as const) {
    test(`an archive whose reply was lost is found by ${name}, and nothing is sent twice`, async (t) => {
      const { f, archiveOf, round, zips, uploads, failingZip } = await world(t)
      const list = await archiveOf({ 'bag.jpg': PHOTO })
      const first = await round('a', list)
      await first.send({ checkpoint: failingZip(first, 'attachment_drop_purchaseorder') })
      assert.deepEqual(await first.reasons(), { provenance: null, archive: 'not_known' })
      await f.fixture.fake.fault('')

      const next = finder === 'first' ? first : await round('b', list, first.runId)
      const before = await uploads()
      await next.send()

      assert.deepEqual(await next.reasons(), { provenance: null, archive: null })
      assert.lengthOf(await zips(), 1)
      const own = finder === 'first' ? 0 : 2
      assert.strictEqual(await uploads(), before + own, 'only the next round’s own records’ files')
    })
  }

  for (const [fault, reason] of [
    ['attachment_drop_purchaseorder', 'not_known'],
    ['attachment_refused_purchaseorder', 'refused'],
  ] as const) {
    test(`a round whose zip was left ${reason} says the order has it once another round’s is there`, async (t) => {
      const { f, archiveOf, round, zips, page, uploads, failingZip } = await world(t)
      const list = await archiveOf({ 'bag.jpg': PHOTO })
      const first = await round('a', list)
      await first.send({ checkpoint: failingZip(first, fault) })
      await f.fixture.fake.fault('')
      assert.deepEqual(await page(first), { archive: reason, held: false })

      const second = await round('b', list, first.runId)
      await second.send()

      assert.deepEqual(await page(second), { archive: null, held: false })
      assert.deepEqual(await page(first), { archive: undefined, held: true })
      const sent = await uploads()
      await first.send()
      assert.strictEqual(await uploads(), sent, 'nothing of the first is due')
      assert.lengthOf(await zips(), 1)
    })
  }

  test('an order deleted in InvenTree gets neither file, and is known to be gone', async (t) => {
    const { f, archiveOf, round, uploads } = await world(t)
    const run = await round('a', await archiveOf({ 'bag.jpg': PHOTO }))
    const { pk } = await f.run(run.runId).prior()
    const read = async () => (await orderLastRead(f.fixture.db.pool, run.runId, pk)).read!.status
    assert.strictEqual(await read(), 'placed')
    await f.fixture.fake.deleteOrder(pk)

    await run.send()

    assert.deepEqual(await run.reasons(), {
      provenance: 'record_deleted',
      archive: 'record_deleted',
    })
    assert.strictEqual(await uploads(), 1, 'only the stock item’s own')
    assert.strictEqual(await read(), 'deleted')
    await run.send()
    assert.strictEqual(await uploads(), 1)
  })

  for (const [what, openMediaStore] of [
    [
      'a stored photo that can’t be read',
      async () => ({ read: () => Promise.reject(new Error('blob_corrupt')) }),
    ],
    ['a store that won’t open', () => Promise.reject(new Error('blob_store_root_invalid'))],
  ] as const) {
    test(`${what} holds up only the archive`, async (t) => {
      const { archiveOf, round, zips } = await world(t)
      const run = await round('a', await archiveOf({ 'bag.jpg': PHOTO }))

      assert.deepEqual(await run.send({ openMediaStore }), { ended: 'sent' })
      assert.deepEqual(await run.reasons(), { provenance: null })
      assert.isEmpty(await zips())

      await run.send()
      assert.deepEqual(await run.reasons(), { provenance: null, archive: null })
    })
  }
})
