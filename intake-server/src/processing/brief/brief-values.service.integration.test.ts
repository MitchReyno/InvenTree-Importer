import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import { randomUUID } from 'node:crypto'
import { editMedia } from '#/media/edit.service.ts'
import { grantMedia } from '#/media/grants.ts'
import { ledLot } from '#test/support/field-figures.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { researcher } from '#test/support/relied-values.ts'
import { edit } from '#test/support/stage-outputs.ts'
import { publishFacts } from '#test/support/value-notices.ts'

useSystemClock()

const BAG = { kind: 'bag', seal: 'opened' }

describe('a Research brief’s values entry', () => {
  test('gives each fact in force, who gave it, how it is used and its reference', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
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

  test('is withheld while a value was read off evidence removed since, as the facts are', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const led = await ledLot(batch)
    await publishFacts(batch, led, { quantity: '500' })
    const research = await researcher(batch)
    assert.isDefined(await research.read())
    await grantMedia(fixture.db.pool, fixture.api.name, 'api')
    const media = await fixture.db.pool.query<{ revision: string; evidence_id: string }>(
      `SELECT b.revision::text, v.evidence_id FROM media_batch b
       JOIN capture_evidence_observation o ON o.id=$2
       JOIN media_version v ON v.id=o.evidence_version_id WHERE b.batch_id=$1`,
      [batchId, led.reading.evidence_observation_id],
    )
    await editMedia(fixture.api.pool, fixture.config, batchId, randomUUID(), {
      expected_revision: media.rows[0].revision,
      change: { kind: 'remove', evidence_ids: [media.rows[0].evidence_id] },
    })
    assert.isUndefined(await research.read())
    // The control: a count of the operator's own came from no evidence.
    await edit(fixture, batchId, {
      kind: 'lot',
      id: led.lot.id,
      quantity: { mode: 'set', value: '500' },
    })
    assert.isDefined(await research.read())
  })
})
