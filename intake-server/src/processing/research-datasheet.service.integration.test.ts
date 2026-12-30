import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { researchingLot } from '#test/support/research-lot.ts'
import { transaction } from '#/db/database.ts'
import { currentDatasheet, researchDatasheet } from './research-datasheet.service.ts'

useSystemClock()

describe('research-datasheet.service', () => {
  test('a lot uses the datasheet of the session it joined last, whatever its group’s number', async (t) => {
    const lot = await researchingLot(t, { grouped: true })
    const { fixture } = lot.batch
    const read = async () => {
      const match = await fixture.db.pool.query<{
        outcome_revision: string
        identity_revision: string
      }>(
        `SELECT outcome_revision::text, identity_revision::text FROM processing_match
         WHERE lot_id=$1`,
        [lot.lotId],
      )
      return transaction(fixture.api.pool, async (client) => [
        (await currentDatasheet(client, lot.lotId))?.url,
        (await researchDatasheet(client, lot.lotId, match.rows[0]!))?.url,
      ])
    }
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
})
