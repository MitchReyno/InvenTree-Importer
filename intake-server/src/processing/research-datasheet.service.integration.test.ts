import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { researchingLot } from '#test/support/research-lot.ts'
import { transaction } from '#/db/database.ts'
import { selectOutputsToDecide } from './identity-notices.repository.ts'
import { finishedIn } from './lot-work.service.ts'
import { currentDatasheet, researchDatasheet } from './research-datasheet.service.ts'

useSystemClock()

/** The address each of the two reads gives for the lot. */
async function datasheetsOf({ batch, lotId }: Awaited<ReturnType<typeof researchingLot>>) {
  const { fixture } = batch
  const match = await fixture.db.pool.query<{
    outcome_revision: string
    identity_revision: string
  }>(
    `SELECT outcome_revision::text, identity_revision::text FROM processing_match
     WHERE lot_id=$1`,
    [lotId],
  )
  return transaction(fixture.api.pool, async (client) => [
    (await currentDatasheet(client, lotId))?.url,
    (await researchDatasheet(client, lotId, match.rows[0]!))?.url,
  ])
}

describe('research-datasheet.service', () => {
  test('a lot uses the datasheet of the session it joined last, whatever its group’s number', async (t) => {
    const lot = await researchingLot(t, { grouped: true })
    const read = () => datasheetsOf(lot)
    // The group's messages number past the first of the lot's next session.
    assert.ok(await lot.publish('LED', 'https://maker.example/first'))
    const earlier = 'https://maker.example/earlier'
    assert.ok(await lot.publish('LED', earlier))
    assert.deepEqual(await read(), [earlier, earlier])

    await lot.end('failed')
    assert.strictEqual(await lot.fresh(true), 'accepted')
    assert.deepEqual(await read(), [earlier, earlier])

    const newer = 'https://maker.example/newer'
    assert.ok(await lot.publish('LED', newer))
    assert.deepEqual(await read(), [newer, newer])

    // Research was about the Part the lot had, so another Part takes nothing from it.
    await lot.changePart()
    assert.deepEqual(await read(), [undefined, undefined])
  })

  test('Research citing a note since rewritten no longer counts, though nothing marked it stale', async (t) => {
    const lot = await researchingLot(t)
    const { pool } = lot.batch.fixture.db
    const url = 'https://maker.example/led'
    // Another output going stale says nothing of this one.
    const earlier = await lot.publish('LED', 'https://maker.example/earlier')
    await lot.count(20)
    const id = await lot.publish('LED', url, { citesPhoto: true })
    const attempt = (await lot.now())!.attempt!
    const decides = () =>
      transaction(pool, async (client) => ({
        finished: await finishedIn(client, attempt, lot.lotId),
        asked: (await selectOutputsToDecide(client, lot.jobId, lot.lotId)).rows.map(
          (row) => row.id,
        ),
      }))
    const markedStale = async () =>
      (
        await pool.query<{ id: string }>(
          'SELECT proposal_id AS id FROM processing_proposal_stale WHERE proposal_id = ANY($1)',
          [[earlier, id]],
        )
      ).rows.map((row) => row.id)
    assert.deepEqual(await markedStale(), [earlier])
    assert.deepEqual(await datasheetsOf(lot), [url, url])
    assert.deepEqual(await decides(), { finished: true, asked: [] })

    await lot.replaceNote('LED 0805 green ×500')
    assert.deepEqual(await markedStale(), [earlier])
    assert.deepEqual(await datasheetsOf(lot), [undefined, undefined])
    assert.deepEqual(await decides(), { finished: false, asked: [id] })
  })
})
