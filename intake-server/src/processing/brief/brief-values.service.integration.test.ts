import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import { randomUUID } from 'node:crypto'
import { confirmedEdit } from '#test/support/media-removal.ts'
import { grantMedia } from '#/media/grants.ts'
import { transaction } from '#/db/database.ts'

import { formedBatch, settleClear, type Batch } from '#test/support/lot-pipeline.ts'
import { readLotEntries, researcher } from '#test/support/relied-values.ts'
import { seedPhoto } from '#test/support/sessions.ts'
import { inlineEntries } from '#test/support/stage-briefs.ts'

import { publishFacts, publishIdentity } from '#test/support/value-notices.ts'
import { withoutRemovedMedia } from './brief-removal.service.ts'
import { edit } from '#test/support/batch-routes.ts'
import { ledLot } from '#test/support/lead-facts.ts'

useSystemClock()

const BAG = { kind: 'bag', seal: 'opened' }

/** The entries that rest on what the lead published, in the order a Research brief has them. */
const WITHHELD = ['identity', 'facts', 'values']

async function removePhoto({ fixture, batchId }: Batch, evidenceId: string) {
  await grantMedia(fixture.db.pool, fixture.api.name, 'api')
  const media = await fixture.db.pool.query<{ revision: string }>(
    'SELECT revision::text FROM media_batch WHERE batch_id=$1',
    [batchId],
  )
  await confirmedEdit(fixture.api.pool, fixture.config, batchId, randomUUID(), {
    expected_revision: media.rows[0].revision,
    change: { kind: 'remove', evidence_ids: [evidenceId] },
  })
}

describe('a Research brief’s values entry', () => {
  test('gives each fact in force, who gave it, how it is used and its reference', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId } = batch
    const led = await ledLot(batch)
    const research = await researcher(batch)
    const ref = (...value: Parameters<typeof research.relied>) => research.relied(...value).ref
    const sealed = await research.read(research.manifest.brief.revision)
    assert.deepEqual(
      sealed?.values.map(({ field, value, used }) => [field, value, used]),
      [
        ['quantity', '500', 'provisional'],
        ['packaging', null, 'blank'],
        ['date_code', null, 'blank'],
        ['condition', null, 'blank'],
      ],
    )

    const factsId = await publishFacts(batch, led, {
      quantity: '500',
      packaging: BAG,
      condition: 'new',
    })
    const from = { kind: 'agent', stage: 'examine', proposal_id: factsId }
    const none = { value: null, from: null, used: 'blank' }
    assert.deepEqual((await research.read())?.values as unknown, [
      { field: 'quantity', value: '500', from, used: 'accepted', ref: ref('quantity', '500') },
      { field: 'packaging', value: BAG, from, used: 'accepted', ref: ref('packaging', BAG) },
      { field: 'date_code', ...none, ref: ref('date_code', null) },
      {
        field: 'condition',
        // As Review's Keep would confirm Examine's "new".
        value: 'unopened',
        from,
        used: 'accepted',
        ref: ref('condition', 'unopened'),
      },
    ])

    const reel = { kind: 'reel', seal: 'sealed' }
    await edit(fixture, batchId, {
      kind: 'lot',
      id: led.lot.id,
      stock: { packaging: { mode: 'set', value: reel }, base: { packaging: { mode: 'inherit' } } },
    })
    assert.deepEqual((await research.read())?.values[1] as unknown, {
      field: 'packaging',
      value: reel,
      from: { kind: 'operator' },
      used: 'accepted',
      ref: ref('packaging', reel),
    })
    // The session's own input keeps what it sealed.
    assert.deepEqual(await research.read(research.manifest.brief.revision), sealed)
  })

  test('gives a lot added by hand and left “Not selected” Examine’s quantity as not used', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId } = batch
    const label = 'Added by hand'
    await edit(fixture, batchId, { kind: 'add_lot', label, part_subject_id: null, note: '' })
    const { id } = await batch.lot(label)
    const select = (mode: 'unset' | 'inherit') =>
      edit(fixture, batchId, { kind: 'lot', id, quantity: { mode } })
    await select('unset')
    const [moved] = (await batch.lot('16 mhz crystal')).evidence_observation_ids
    await edit(fixture, batchId, { kind: 'observation_move', observation_id: moved, lot_id: id })
    const led = await ledLot(batch, label)
    const torn = {
      determined: false,
      why: 'The label is torn.',
      question: { prompt: 'How many crystals are in the bag?', free_text: true },
    }
    await publishIdentity(batch, led, { mpn: 'ABM3-16.000MHZ' })
    await publishFacts(batch, led, { packaging: BAG }, { quantity: torn })
    await settleClear(fixture)

    // The claim seals the brief, so one the schema refuses stops the lot here.
    const research = await researcher(batch, label)
    const given = async (revision?: string) =>
      (await research.read(revision))?.values
        .slice(0, 2)
        .map(({ value, used }) => [value, used]) as unknown
    const undetermined = [
      [{ unknown: true }, 'blank'],
      [BAG, 'accepted'],
    ]
    assert.deepEqual(await given(research.manifest.brief.revision), undetermined)
    assert.deepEqual(await given(), undetermined)

    await publishFacts(batch, led, { quantity: '4', packaging: BAG })
    for (const mode of ['unset', 'inherit'] as const) {
      await select(mode)
      assert.deepEqual(
        await given(),
        [
          ['4', 'blank'],
          [BAG, 'accepted'],
        ],
        mode,
      )
    }
  })

  test('is withheld while a value was read off evidence removed since, as the facts are', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId } = batch
    const led = await ledLot(batch)
    await publishFacts(batch, led, { quantity: '500' })
    const research = await researcher(batch)
    assert.isDefined(await research.read())
    const seen = await fixture.db.pool.query<{ evidence_id: string }>(
      `SELECT v.evidence_id FROM capture_evidence_observation o
       JOIN media_version v ON v.id=o.evidence_version_id WHERE o.id=$1`,
      [led.reading.evidence_observation_id],
    )
    await removePhoto(batch, seen.rows[0].evidence_id)
    assert.isUndefined(await research.read())
    // The control: a count of the operator's own came from no evidence.
    await edit(fixture, batchId, {
      kind: 'lot',
      id: led.lot.id,
      quantity: { mode: 'set', value: '500' },
    })
    assert.isDefined(await research.read())
  })

  test('is withheld, as the identity is, when the lot’s removed photo is only in the set they cite', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId } = batch
    const photo = await seedPhoto(fixture, batchId, { width: 768, height: 512 }, 'Back of the reel')
    await edit(fixture, batchId, {
      kind: 'observation',
      evidence_version_id: photo.version,
      page: 1,
      region: {
        kind: 'pixels',
        x: 10,
        y: 10,
        width: 100,
        height: 100,
        source_width: 768,
        source_height: 512,
      },
      lot_id: (await batch.lot('led 0603 red')).id,
    })
    // Both name only the first photo's observation.
    const led = await ledLot(batch)
    await publishIdentity(batch, led, { mpn: 'LTST-C190KRKT' })
    await publishFacts(batch, led, { quantity: '500' })
    await settleClear(fixture)
    const { manifest, attemptId } = await researcher(batch)
    const delivered = async () =>
      transaction(fixture.db.pool, async (client) => {
        const kept = await withoutRemovedMedia(client, batchId, inlineEntries(manifest))
        return kept.map(({ kind }) => kind).filter((kind) => WITHHELD.includes(kind))
      })
    assert.deepEqual(await delivered(), WITHHELD)

    await removePhoto(batch, photo.evidence)

    assert.deepEqual(await delivered(), [])

    // Published again from what is left, they rest on nothing removed.
    const left = await ledLot(batch)
    await publishIdentity(batch, left, { mpn: 'LTST-C190KRKT' })
    await publishFacts(batch, left, { quantity: '500' })
    await settleClear(fixture)
    // The lot stays in its session, whose sealed brief still withholds them; reading the lot gives them.
    const { attemptId: again } = await researcher(batch)
    assert.strictEqual(again, attemptId)
    assert.deepEqual(await delivered(), [])
    const kept = await readLotEntries(batch, attemptId, led.lot.id)
    assert.includeMembers(
      kept.map(({ kind }) => kind),
      WITHHELD,
    )
  })
})
