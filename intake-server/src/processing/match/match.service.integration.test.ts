import { randomUUID } from 'node:crypto'
import { assert, test, describe } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { settleMatch } from '#test/support/lot-pipeline.ts'
import { RES_0144, matchFixture, operatorLots, stageJobs } from '#test/support/match-lots.ts'
import { matchOf } from '#test/support/batch-routes.ts'
import { MPN } from '#test/support/known-parts.ts'

useSystemClock()

describe('checking lots again', () => {
  test('InvenTree unavailable holds both stages until Check again can search', async (t) => {
    const { fixture, fake, reader } = await matchFixture(t, RES_0144)
    const { capture, a } = await operatorLots(fixture, '1N4148W-7-F')
    await fake.fault('read_unavailable')
    await settleMatch(fixture, reader)
    const held = (await matchOf(fixture, capture.batch.id)).lots.find((lot) => lot.lot_id === a.id)!
    assert.strictEqual(held.state, 'unavailable')
    assert.deepEqual(held.waits, ['research', 'images'])
    assert.deepEqual(await stageJobs(fixture, a.id), [])
    await fake.fault('none')
    await fixture.http(`/batches/${capture.batch.id}/match/checks`, { lot_ids: [a.id] })
    await settleMatch(fixture, reader)
    assert.strictEqual(
      (await matchOf(fixture, capture.batch.id)).lots.find((lot) => lot.lot_id === a.id)!.state,
      'clear',
    )
    assert.strictEqual((await stageJobs(fixture, a.id)).length, 2)
  })

  test('checking a whole batch skips a lot with nothing to search with, and one lot asked alone refuses', async (t) => {
    const { fixture, reader } = await matchFixture(t)
    const { capture, a } = await operatorLots(fixture, MPN)
    await settleMatch(fixture, reader)
    // A lot id with nothing to search with is skipped when the whole batch is checked.
    const several = await fixture.http(`/batches/${capture.batch.id}/match/checks`, {
      lot_ids: [a.id, randomUUID()],
    })
    assert.strictEqual(several.status, 202, JSON.stringify(several.value))
    assert.deepEqual(
      (several.value as { lots: { lot_id: string }[] }).lots.map((lot) => lot.lot_id),
      [a.id],
    )
    // The server finds the batch's lots itself: one added since the last check is searched too.
    const { value: now } = await fixture.http(`/batches/${capture.batch.id}`)
    const shared = (now.lots as { id: string; part_subject_id: string | null }[]).find(
      (lot) => lot.id === a.id,
    )!.part_subject_id
    const added = await fixture.http(`/batches/${capture.batch.id}/edits`, {
      expected_revision: now.revision,
      change: { kind: 'add_lot', label: 'Second reel', note: '', part_subject_id: shared },
    })
    assert.strictEqual(added.status, 200, JSON.stringify(added.value))
    const live = (added.value.lots as { id: string }[]).map((lot) => lot.id)
    assert.lengthOf(live, now.lots.length + 1)
    const whole = await fixture.http(`/batches/${capture.batch.id}/match/checks`, {
      scope: 'batch',
    })
    assert.strictEqual(whole.status, 202, JSON.stringify(whole.value))
    assert.deepEqual(
      (whole.value as { lots: { lot_id: string }[] }).lots.map((lot) => lot.lot_id),
      live.sort(),
    )
    const alone = await fixture.http(`/batches/${capture.batch.id}/match/checks`, {
      lot_ids: [randomUUID()],
    })
    assert.strictEqual((alone.value as { code: string }).code, 'match_not_searchable')
  })
})
