import type { RestructureDto } from '@invimport/contracts'
import { check } from '@invimport/test-kit/sequence'
import { randomUUID } from 'node:crypto'
import { assert, describe, expect, test } from 'vitest'
import { grantMedia } from '#/media/grants.ts'
import { CaptureError } from './model.ts'
import { grantManual } from '#/review/grants.ts'
import { edit, snapshotOf } from '#test/support/batch-routes.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { confirmedEdit } from '#test/support/media-removal.ts'
import { previewedCommands } from '#test/support/previewed-commands.ts'
import { processingFixture } from '#test/support/processing.ts'
import { regionSteps, runRegionSequence, type RegionWorld } from '#test/support/region-sequence.ts'
import { seedPhoto } from '#test/support/sessions.ts'

useSystemClock()

/** Five regions in one lot of a batch with two photos, two of them on the photo that stays. */
async function withRegions(
  run: (
    world: RegionWorld & { split: (children: string[][]) => Promise<unknown> },
  ) => Promise<void>,
) {
  const fixture = await processingFixture()
  try {
    const { batch } = await fixture.seedCapture()
    const size = { width: 768, height: 512 }
    const removable = await seedPhoto(fixture, batch.id, size)
    const kept = await seedPhoto(fixture, batch.id, size)
    await grantMedia(fixture.db.pool, fixture.api.name, 'api')
    await grantManual(fixture.db.pool, fixture.api.name, 'api')
    for (const label of ['First', 'Second']) {
      await edit(fixture, batch.id, { kind: 'add_lot', label, note: label, part_subject_id: null })
    }
    const lots = (await snapshotOf(fixture, batch.id)).lots.slice(-2).map((lot) => lot.id)
    for (const [n, photo] of [removable, kept, removable, kept, removable].entries()) {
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
          source_width: size.width,
          source_height: size.height,
        },
        lot_id: lots[0],
      })
    }
    let removed = false
    await run({
      lots: lots as [string, string],
      read: () => snapshotOf(fixture, batch.id),
      stored: async () => {
        const { rows } = await fixture.db.pool.query(
          `SELECT o.id, m.lot_id AS lot, o.same_item_as AS "sameItemAs"
           FROM capture_evidence_observation o
           LEFT JOIN capture_lot_evidence_observation m
             ON m.evidence_observation_id = o.id AND m.status = 'active'
           WHERE o.batch_id = $1 ORDER BY o.created_at, o.id`,
          [batch.id],
        )
        return rows
      },
      send: async (change, expected_revision) => {
        const reply = await fixture.http(`/batches/${batch.id}/edits`, {
          expected_revision,
          change,
        })
        return reply.status === 200 ? 'saved' : (reply.value as { code: string }).code
      },
      setPhoto: async (state) => {
        if (removed === (state === 'remove')) {
          return
        }
        removed = !removed
        const { rows } = await fixture.db.pool.query(
          'SELECT revision::text FROM media_batch WHERE batch_id = $1',
          [batch.id],
        )
        const change = { kind: state, evidence_ids: [removable.evidence] }
        const send = () =>
          confirmedEdit(fixture.api.pool, fixture.config, batch.id, randomUUID(), {
            expected_revision: rows[0].revision,
            change,
          })
        // A save racing the delete can change what it does, and the operator then confirms again.
        await send().catch((error: unknown) => {
          if (!(error instanceof CaptureError) || error.code !== 'impact_changed') {
            throw error
          }
          return send()
        })
      },
      split: async (children) => {
        const change = {
          kind: 'split_lot',
          lot_id: lots[0],
          children: children.map((observation_ids, n) => ({
            label: `Part ${n}`,
            quantity: '1',
            observation_ids,
          })),
        } as RestructureDto['change']
        const { revision } = await snapshotOf(fixture, batch.id)
        const review = previewedCommands(fixture.api.pool, fixture.config)
        return review.restructure(batch.id, randomUUID(), { expected_revision: revision, change })
      },
    })
  } finally {
    await fixture.dispose()
  }
}

describe('evidence-observations.service', () => {
  test('no order of moves, marks and deleted photos ends a stored mark nobody saw', async () => {
    await withRegions(async (world) => {
      await check('intake/region-edits-stored', 'postgresql', [regionSteps], async (steps) => {
        await runRegionSequence(world, steps)
      })
    })
  })

  test('a split takes the regions on a deleted photo along, unless what shows has changed', async () => {
    await withRegions(async (world) => {
      const [one, two, three, four, five] = (await world.stored()).map((item) => item.id)
      const { evidence_observations: shown, revision } = await world.read()
      const as = (id: string) => ({
        lot_id: shown.find((item) => item.id === id)!.lot_id,
        group: [id],
      })
      const mark = { kind: 'observation_same_item', observation_id: one, same_as: two }
      assert.strictEqual(
        await world.send({ ...mark, shown: as(one), same_as_shown: as(two) }, revision),
        'saved',
      )
      await world.setPhoto('remove')
      const children = [[two], [four]]
      await world.setPhoto('restore')
      const before = await world.stored()
      await expect(world.split(children)).rejects.toMatchObject({ code: 'region_changed' })
      assert.deepEqual(await world.stored(), before)

      // The regions named for a new lot are on the photo since deleted.
      await world.setPhoto('remove')
      await expect(world.split([[one, two], [four]])).rejects.toMatchObject({
        code: 'region_changed',
      })
      assert.deepEqual(await world.stored(), before)

      await world.split(children)
      const after = new Map((await world.stored()).map((item) => [item.id, item]))
      assert.strictEqual(after.get(one)!.lot, after.get(two)!.lot)
      assert.strictEqual(after.get(one)!.sameItemAs, two)
      assert.notStrictEqual(after.get(two)!.lot, after.get(four)!.lot)
      // In no group that shows, so nothing says where they go.
      assert.deepEqual(
        [three, five].map((id) => after.get(id)!.lot),
        [world.lots[0], world.lots[0]],
      )
    })
  })
})
