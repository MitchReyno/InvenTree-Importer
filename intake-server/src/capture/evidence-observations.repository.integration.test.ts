import { useSystemClock } from '#test/support/clocks.ts'
import { testCleanup } from '@invimport/test-kit'
import { assert, describe, test, type TestContext } from 'vitest'
import { transaction } from '#/db/database.ts'
import { edit, snapshotOf } from '#test/support/batch-routes.ts'
import { processingFixture } from '#test/support/processing.ts'
import { seedPhoto } from '#test/support/sessions.ts'
import {
  clearBrokenSameItems,
  selectSameItemGroup,
  updateEvidenceObservations,
} from './evidence-observations.repository.ts'

useSystemClock()

/** Three regions in one lot and a fourth in none, with the first two marked as one item. */
async function marked(t: TestContext) {
  const fixture = await processingFixture()
  testCleanup(t).after(() => fixture.dispose())
  const { batch } = await fixture.seedCapture()
  const photo = await seedPhoto(fixture, batch.id, { width: 768, height: 512 })
  await edit(fixture, batch.id, {
    kind: 'add_lot',
    label: 'One',
    note: 'One',
    part_subject_id: null,
  })
  const lot = (await snapshotOf(fixture, batch.id)).lots.at(-1)!.id
  for (const [n, lot_id] of [lot, lot, lot, null].entries()) {
    await edit(fixture, batch.id, {
      kind: 'observation',
      evidence_version_id: photo.version,
      page: 1,
      region: {
        kind: 'pixels',
        x: n * 100,
        y: 0,
        width: 50,
        height: 50,
        source_width: 768,
        source_height: 512,
      },
      lot_id,
    })
  }
  const ids = (await snapshotOf(fixture, batch.id)).evidence_observations.map((item) => item.id)
  const [observation_id, same_as] = [ids[1], ids[0]]
  await edit(fixture, batch.id, { kind: 'observation_same_item', observation_id, same_as })
  return { pool: fixture.db.pool, batchId: batch.id, ids }
}

describe('evidence-observations.repository', () => {
  test('a group is the observation its marks name and those marked with it', async (t) => {
    const { pool, batchId, ids } = await marked(t)
    await transaction(pool, async (client) => {
      const rows = await selectSameItemGroup(client, batchId, ids[0])
      assert.sameDeepMembers(rows, [
        { id: ids[0], sameItemAs: null },
        { id: ids[1], sameItemAs: ids[0] },
      ])
    })
  })

  test('only marks between two lots, or a lot and none, are cleared', async (t) => {
    const { pool, batchId, ids } = await marked(t)
    const [one, two, three, four] = ids
    await transaction(pool, async (client) => {
      const marks = async () => {
        await clearBrokenSameItems(client, batchId)
        return (await selectSameItemGroup(client, batchId, one)).map((row) => row.id).sort()
      }
      await updateEvidenceObservations(client, [three, four], { sameItemAs: one })
      assert.deepEqual(await marks(), [one, two, three].sort())

      await client.query(
        'DELETE FROM capture_lot_evidence_observation WHERE evidence_observation_id = ANY($1)',
        [[one, two]],
      )
      assert.deepEqual(await marks(), [one, two].sort())
    })
  })
})
