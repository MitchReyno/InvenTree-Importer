import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { matchOwningStage, researchOwnedLots } from './work.service.ts'
import { setBatchPause } from '#/agents/pause.service.ts'
import { transaction } from '#/db/database.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { lotMatch } from '#test/support/identify-lots.ts'
import { snapshotOf } from '#test/support/batch-routes.ts'
import { REEL } from '#test/support/known-parts.ts'

useSystemClock()

describe('the stage that owns a lot’s Match', () => {
  test('a lot Match routed to identify stays Research’s through Check again, before Research is claimed', async (t) => {
    // Paused before Match settles, so the claim leaves Research unclaimed, as a paused batch does.
    const { fixture, batchId } = await formedBatch(t, {
      identify: true,
      note: REEL,
      beforeMatch: (pausing, id) =>
        setBatchPause(pausing.db.pool, pausing.config, id, true).then(() => undefined),
    })
    const lot = (await snapshotOf(fixture, batchId)).lots.find((item) => item.origin === 'agent')!
    assert.strictEqual((await lotMatch(fixture, batchId, lot.id)).state, 'identifying')
    const claimed = await fixture.db.pool.query(
      `SELECT 1 FROM processing_attempt_lot m JOIN processing_job j ON j.id=m.job_id
     WHERE j.subject_id=$1 AND j.stage='research'`,
      [lot.id],
    )
    assert.strictEqual(claimed.rowCount, 0, 'Research hasn’t been claimed for the lot yet')

    const checked = await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [lot.id] })
    assert.strictEqual(checked.status, 202, JSON.stringify(checked.value))
    const searching = await lotMatch(fixture, batchId, lot.id)
    assert.strictEqual(searching.state, 'searching')

    const owned = await transaction(fixture.db.pool, (client) => researchOwnedLots(client, batchId))
    assert.ok(owned.has(lot.id), 'the identify routing keeps the lot Research’s')
    assert.strictEqual(matchOwningStage(searching, owned), 'research')
  })
})
