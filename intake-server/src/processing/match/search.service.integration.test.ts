import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { ledLot } from '#test/support/field-figures.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { fakeMatchReader } from '#test/support/match-reader.ts'
import { publishIdentity } from '#test/support/value-notices.ts'
import { matchSearch } from './search.service.ts'
import { decodeRequest } from './state.service.ts'

useSystemClock()

const MPN = 'LTST-C191KRKT'

describe('match search.service', () => {
  test('a search keeps each found Part’s MPN and maker, from its own manufacturer Part', async (t) => {
    const batch = await formedBatch(t)
    const { fixture } = batch
    const { fake, reader } = await fakeMatchReader(t, fixture)
    const maker = { mpn: MPN, manufacturer: 61, manufacturer_name: 'Lite-On' }
    await fake.seedMatch({
      parts: [
        { pk: 415, name: 'Red LED' },
        { pk: 416, name: MPN },
      ],
      manufacturerParts: [{ pk: 1, part: 415, ...maker }],
    })
    const led = await ledLot(batch)
    await publishIdentity(batch, led, { mpn: MPN, manufacturer: 'Lite-On' })
    const requested = await fixture.db.pool.query<{ request_bytes: Buffer }>(
      `SELECT request_bytes FROM processing_match_search WHERE lot_id=$1
       ORDER BY generation DESC LIMIT 1`,
      [led.lot.id],
    )
    const request = decodeRequest(requested.rows[0].request_bytes)
    const search = matchSearch(fixture.api.pool, fixture.config, reader)

    const found = await search(request)
    assert.sameDeepMembers(found.part_identities ?? [], [
      {
        part_pk: '415',
        makers: [{ mpn: MPN, manufacturer: { pk: '61', name: 'Lite-On' } }],
        complete: true,
      },
      { part_pk: '416', makers: [], complete: true },
    ])

    // InvenTree refuses to list company parts of a Part it doesn't mark purchaseable.
    await fake.setPurchaseable('416', false)
    const unbuyable = await search(request)
    assert.strictEqual(unbuyable.searched, 'remote')
    const offered = unbuyable.candidates.flatMap((item) => (item.kind === 'part' ? [item] : []))
    assert.sameDeepMembers(
      offered.map((item) => [item.part.pk, item.company_parts_apply]),
      [
        ['415', undefined],
        ['416', false],
      ],
    )
    assert.isFalse(
      offered
        .find((item) => item.part.pk === '416')!
        .missing.some((item) => item.kind === 'manufacturer_part'),
    )

    // A Part the operator chose is read for itself, whatever the lot's keys find.
    const chosen = await search({ ...request, reason: 'operator_choice', chosen_part_pk: '415' })
    assert.deepEqual(chosen.candidates, [])
    assert.deepEqual(chosen.part_identities, [
      {
        part_pk: '415',
        makers: [{ mpn: MPN, manufacturer: { pk: '61', name: 'Lite-On' } }],
        complete: true,
      },
    ])
  })
})
