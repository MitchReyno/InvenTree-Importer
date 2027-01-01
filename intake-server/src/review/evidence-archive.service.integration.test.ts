import { assert, describe, test, type TestContext } from 'vitest'
import type { ManualPreviewDto } from '@invimport/contracts'
import { sha256 } from '#/digest.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { readRun, startRun } from '#test/support/manual-dispatch.ts'
import { mediaEditor } from '#test/support/media-removal.ts'
import { orderedBatch } from '#test/support/ordered-batch.ts'
import { applyDispatched, pressFiles, sendFiles } from '#test/support/record-files-pass.ts'
import { seedReadyVersion } from '#test/support/ready-version.ts'

useSystemClock()

const MIB = 1024 * 1024

describe('evidence-archive.service', () => {
  /** A batch with an order that stays open over its rounds. */
  async function world(t: TestContext, extraLots = 0) {
    const batch = await orderedBatch(t, undefined, extraLots)
    const { fixture, approve } = batch
    await fixture.fake.setOrderSetting('PURCHASEORDER_AUTO_COMPLETE', false)

    const zips = async () =>
      (
        await fixture.db.pool.query<{ filename: string; bytes: Buffer }>(
          `SELECT filename, bytes FROM fake_part_attachment
           WHERE model_type='purchaseorder' AND filename LIKE '%.zip'`,
        )
      ).rows

    /** Approves and applies a round, sends its files, and reads what the page is told. */
    async function round(preview: ManualPreviewDto) {
      const { status, value } = await approve(preview)
      assert.strictEqual(status, 200, JSON.stringify(value))
      await applyDispatched(fixture, await startRun(fixture, value.run_id))
      const read = async () => (await readRun(fixture, value.run_id)).record_files
      const waiting = await read()
      assert.isTrue(await sendFiles(fixture))
      return { waiting, sent: await read(), read }
    }
    return { ...batch, round, zips }
  }

  test('a batch’s photos go to its order once, but for those too large, and each page says so', async (t) => {
    const { b, ticking, prepared, plan, round, zips, fixture, batchId } = await world(t)
    const scan = Buffer.alloc(11 * MIB, 'scan')
    await seedReadyVersion(fixture, batchId, 'application/pdf', scan, 'scan.pdf')
    const offered = await prepared()
    assert.deepInclude(offered.evidence_archive, { chosen: true, held_already: false })
    const unticked = await ticking({ attaches_archive: false })
    assert.deepEqual(unticked.evidence_archive, { ...offered.evidence_archive, chosen: false })
    assert.notProperty((await plan(unticked)).recordFiles, 'archiveDigest')

    const preview = await ticking({ attaches_archive: true })
    const { file_count: count, byte_size: size, ...said } = preview.evidence_archive!
    assert.deepEqual(said, {
      chosen: true,
      held_already: false,
      left_out: [{ name: said.left_out[0]!.name, byte_size: String(scan.length) }],
    })
    assert.match(said.left_out[0]!.name, /^\d{3} scan\.pdf$/)
    const { waiting, sent } = await round(preview)

    const outcome = { file_count: count, left_out: said.left_out }
    assert.deepEqual(waiting!.round_archive, { ...outcome, result: 'not_sent' })
    assert.deepInclude(sent, { ended: 'done', unattached: [] })
    assert.deepEqual(sent!.round_archive, { ...outcome, result: 'attached' })
    const [zip] = await zips()
    assert.strictEqual(zip!.bytes.length, Number(size))
    assert.include(zip!.filename, sha256(zip!.bytes).toString('hex').slice(0, 12))

    const second = await prepared([b])
    assert.deepInclude(second.evidence_archive, { chosen: true, held_already: true })
    const later = await round(second)
    assert.deepEqual(later.sent!.round_archive, { ...outcome, result: 'held_already' })
    assert.strictEqual(later.sent!.ended, 'done')
    assert.lengthOf(await zips(), 1)
  })

  test('a round that sent none says the order has its zip, whatever a later round adds', async (t) => {
    const { a, b, lots, prepared, round, zips, fixture, batchId } = await world(t, 1)
    const add = (label: string) =>
      seedReadyVersion(fixture, batchId, 'application/pdf', Buffer.from(label), label)
    await round(await prepared([a]))
    const second = await round(await prepared([b]))
    assert.strictEqual(second.sent!.round_archive!.result, 'held_already')
    await add('invoice.pdf')

    const third = await round(await prepared([lots[2]!]))

    assert.strictEqual(third.sent!.round_archive!.result, 'attached')
    assert.lengthOf(await zips(), 2)
    assert.deepEqual(await second.read(), second.sent)
    assert.isFalse(second.sent!.can_attach)
  })

  test('a stored photo that can’t be read leaves the archive to try again, and attaches the rest', async (t) => {
    const { prepared, approve, fixture } = await orderedBatch(t)
    const preview = await prepared()
    const runId = (await approve(preview)).value.run_id as string
    await applyDispatched(fixture, await startRun(fixture, runId))
    const { store } = fixture
    const read = store!.read.bind(store)
    store!.read = () => Promise.reject(new Error('blob_corrupt'))
    await sendFiles(fixture)

    const stopped = (await readRun(fixture, runId)).record_files!
    assert.deepInclude(stopped, { state: 'ended', ended: 'failed', can_attach: true })
    assert.isEmpty(stopped.unattached)
    assert.strictEqual(stopped.round_archive!.result, 'not_sent')

    store!.read = read
    assert.strictEqual((await pressFiles(fixture, runId, 'attach')).status, 200)
    await sendFiles(fixture)
    const again = (await readRun(fixture, runId)).record_files!
    assert.strictEqual(again.ended, 'done')
    assert.strictEqual(again.round_archive!.result, 'attached')
  })

  for (const [where, bytes] of [
    ['holds', Buffer.from('a photo of the box')],
    ['names as left out', Buffer.alloc(11 * MIB, 'box')],
  ] as const) {
    test(`approval refuses once a photo the archive ${where} is removed`, async (t) => {
      const { prepared, approve, fixture, batchId } = await orderedBatch(t)
      await seedReadyVersion(fixture, batchId, 'image/png', bytes, 'box.png')
      const media = mediaEditor(fixture.api.pool, fixture.config, batchId)
      const box = (await media.snapshot()).evidence.find(({ label }) => label === 'box.png')!
      const preview = await prepared()
      assert.lengthOf(preview.evidence_archive!.left_out, where === 'holds' ? 0 : 1)
      await media.applied({ kind: 'remove', evidence_ids: [box.id] })

      const { status, value } = await approve(preview)

      assert.deepEqual([status, value.code], [409, 'approval_evidence_removed'])
    })
  }
})
