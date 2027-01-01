import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { isLeadEvidence } from '#/media/lead-evidence.ts'
import { leadEvidenceSql } from '#/media/lead-evidence.repository.ts'
import { grantMedia } from '#/media/grants.ts'
import { markFetched } from '#test/support/fetched-media.ts'
import { mediaEditor } from '#test/support/media-removal.ts'
import { processingFixture } from '#test/support/processing.ts'
import { seedPhoto } from '#test/support/sessions.ts'

useSystemClock()

describe('lead-evidence.repository', () => {
  test('the query picks the files `isLeadEvidence` does, as they are linked, grouped and taken back', async (t) => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    testCleanup(t).after(() => fixture.dispose())
    const { pool } = fixture.db
    const { batch } = await fixture.seedCapture()
    await grantMedia(pool, fixture.api.name, 'api')
    const media = mediaEditor(fixture.api.pool, fixture.config, batch.id)
    const seed = (label: string) => seedPhoto(fixture, batch.id, { width: 612, height: 792 }, label)
    await seed('upload')
    const files = { linked: await seed('linked'), grouped: await seed('grouped') }
    for (const [label, { evidence }] of Object.entries(files)) {
      await markFetched(pool, evidence, `https://maker.example/${label}.pdf`)
    }
    /** The lead's files by the query, once `isLeadEvidence` has given the same. */
    const leads = async () => {
      const { rows } = await pool.query<{ evidence_id: string }>(
        `SELECT v.evidence_id FROM media_version v WHERE v.batch_id=$1 AND ${leadEvidenceSql('v')}`,
        [batch.id],
      )
      const { evidence } = await media.snapshot()
      const labels = (ids: string[]) =>
        evidence.filter(({ id }) => ids.includes(id)).map(({ label }) => label)
      const found = labels(rows.map((row) => row.evidence_id))
      assert.sameMembers(found, labels(evidence.filter(isLeadEvidence).map(({ id }) => id)))
      return found.sort()
    }
    assert.deepEqual(await leads(), ['upload'])

    const link = {
      kind: 'link',
      evidence_id: files.linked.evidence,
      subject_id: batch.lots[0]!.id,
    } as const
    const move = { kind: 'move', evidence_id: files.grouped.evidence } as const
    await media.applied({ ...link, linked: true })
    const bench = (await media.applied({ kind: 'group', label: 'Bench' })).groups[0]!
    await media.applied({ ...move, group_id: bench.id })
    assert.deepEqual(await leads(), ['grouped', 'linked', 'upload'])

    await media.applied({ ...link, linked: false })
    await media.applied({ ...move, group_id: null })
    assert.deepEqual(await leads(), ['upload'])
  })
})
