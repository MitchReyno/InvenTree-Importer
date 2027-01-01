import { randomUUID } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import { transaction } from '#/db/database.ts'
import { snapshotOf } from '#test/support/batch-routes.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { existingPartBatch } from '#test/support/existing-part-batch.ts'
import { seedOriginal, seedPages } from '#test/support/stage-images.ts'
import { selectDatasheet } from '#test/support/stage-preparation.ts'
import {
  countGroups,
  insertGroup,
  selectChosenFileDigests,
  selectGroups,
  selectLatestAttachmentSelections,
} from './groups.repository.ts'

useSystemClock()

describe('groups.repository', () => {
  test('a Part’s last choice of file is read with its bytes, whichever upload it was', async (t) => {
    const { fixture, batchId, a } = await existingPartBatch(t)
    const { pool } = fixture.db
    const { lots } = await snapshotOf(fixture, batchId)
    const subjectId = lots.find(({ id }) => id === a)!.part_subject_id!
    const bytes = Buffer.from('%PDF-1.4 a datasheet')
    const upload = (content: Buffer) =>
      seedOriginal(fixture, batchId, 'application/pdf', [], content)
    const first = await upload(bytes)
    const again = await upload(bytes)
    const other = await upload(Buffer.from('%PDF-1.4 another'))
    assert.notStrictEqual(first.version, again.version)
    const chosen = () =>
      transaction(pool, async (client) => {
        const [digests, selections] = [
          await selectChosenFileDigests(client, batchId),
          await selectLatestAttachmentSelections(client, batchId),
        ]
        const ofPart = digests.find((row) => row.subjectId === subjectId)!
        assert.strictEqual(
          selections.find((row) => row.subject_id === subjectId)!.mode,
          ofPart.mode,
        )
        return [ofPart.mode, ofPart.destination, ofPart.digest?.toString('hex') ?? null]
      })

    await selectDatasheet(fixture, batchId, a, first)
    const digest = (await chosen())[2]
    assert.match(digest!, /^[0-9a-f]{64}$/)
    await selectDatasheet(fixture, batchId, a, other)
    assert.notStrictEqual((await chosen())[2], digest)
    await selectDatasheet(fixture, batchId, a, again)
    assert.deepEqual(await chosen(), ['selected', 'part_attachment', digest])
    await selectDatasheet(fixture, batchId, a, 'declined')
    assert.deepEqual(await chosen(), ['declined', 'part_attachment', null])
  })

  test('a Part’s chosen pages are read with the document they were cut from', async (t) => {
    const { fixture, batchId, a } = await existingPartBatch(t)
    const book = await seedOriginal(fixture, batchId, 'application/pdf')
    const { version: pages } = await seedPages(fixture, batchId, book)
    await selectDatasheet(fixture, batchId, a, { version: pages })
    const [chosen] = await transaction(fixture.db.pool, (client) =>
      selectChosenFileDigests(client, batchId),
    )
    const { rows } = await fixture.db.pool.query<{ id: string; blob_digest: Buffer }>(
      'SELECT id, blob_digest FROM media_version WHERE id = ANY($1)',
      [[book.version, pages]],
    )
    const digestOf = (version: string) => rows.find(({ id }) => id === version)!.blob_digest
    assert.deepEqual(chosen!.digest, digestOf(pages))
    assert.deepEqual(chosen!.sourceDigest, digestOf(book.version))
    const { kind, mediaType, versionId, sourceId, sourceSize } = chosen!
    assert.deepEqual(
      [kind, mediaType, versionId, sourceId],
      ['derived', 'application/pdf', pages, book.version],
    )
    assert.match(sourceSize!, /^[1-9]\d*$/)
  })

  test('a group is counted and listed in its own batch only', async (t) => {
    const { fixture, batchId } = await existingPartBatch(t)
    await transaction(fixture.db.pool, async (client) => {
      const [before] = await countGroups(client, batchId)
      const group = { id: randomUUID(), batchId, label: 'Bench', actorId: fixture.identity.actor }
      await insertGroup(client, group)
      const [after] = await countGroups(client, batchId)
      assert.strictEqual(Number(after!.count), Number(before!.count) + 1)
      const listed = await selectGroups(client, batchId)
      assert.deepInclude(listed, { id: group.id, label: 'Bench' })
      assert.isEmpty(await selectGroups(client, randomUUID()))
    })
  })
})
